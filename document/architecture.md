# 전체 구조

## 구성

```
 ┌─ 화면 (renderer) ───────┐         ┌─ main ─────┐        ┌─ worker ──────────────────┐
 │ src/renderer/*.ts       │◄───────►│ src/main/  │◄──────►│ src/lib/backend.ts        │
 │   SVG Diagram, 입력     │ preload │ main.ts    │        │   ├ clock-model.ts        │
 └─────────────────────────┘         └────────────┘        │   ├ solver.ts             │
                                                           │   ├ chip-loader.ts        │── chips/
                                                           │   └ driver.ts ─ addon ────┼── libclk_sim_<chip>.so
                                                           └───────────────────────────┘── projects/, layouts/
```

원칙: **규칙과 계산은 `src/lib/`(과 Chipset Driver)에만 두고, 화면은 표시와 입력만 맡는다.**

**Chipset에 의존하는 것은 Data(`chips/`, `prebuilt/lib/`)에만 둔다.** `src/`에는 Chipset·Sheet·Clock 이름을 조건으로 쓰는 코드가 없고, Test가 Chip 이름을 검사한다.

## Module

| Module | 파일 | 역할 |
|---|---|---|
| Evaluator | `src/lib/clock-model.ts` | Chip 정의와 상태로 주파수·오류·Register를 계산. I/O 없음 |
| Solver | `src/lib/solver.ts` | 목표 주파수를 만족하는 설정 탐색([solver.md](solver.md)) |
| Chip Loader | `src/lib/chip-loader.ts` | `chips/<chip>/`의 YAML을 합치고 검증, 파일이 바뀌면 다시 읽음 |
| Driver Access | `src/lib/driver*.ts`, `src/lib/clk-sim.ts`, `native/clk_sim_addon.c` | clk_sim Library Load와 호출([driver-api.md](driver-api.md)). Addon은 Function Table과 Process Global lock만 노출함 |
| Clock 구조 | `src/shared/structure.ts` | PLL Cell, Clock 묶음을 Node의 종류와 연결로 판단. Generator와 화면이 같이 씀 |
| Register 순서 | `src/lib/register-sequence.ts`, `src/shared/register-format.ts` | Clock 설정에 필요한 Register 쓰기 순서와 Tool별 표기 |
| Chip 정의 생성 | `src/tools/chipgen.ts`, `src/tools/chipgen/` | clk_sim Library에서 `chips/<chip>/` 생성 |
| Backend | `src/lib/backend.ts` | Request → Response([api.md](api.md)), Project·Layout 파일 |
| 앱 | `src/main/` | 창, IPC, Backend worker |
| 화면 | `renderer/` | Diagram과 Panel |

`src/lib/`은 Electron을 모른다. 그래서 Test는 `node --test`로 바로 돌린다.

## 실행 흐름

1. `src/main/main.ts`가 worker를 만들고 `renderer/index.html`을 창에 연다.
2. Page는 `window.clk.request(method, route, body)` 하나로만 Backend를 부른다(`src/main/preload.ts`).
3. main은 Request를 worker로 넘긴다. Solver가 오래 걸려도 창이 멈추지 않는다. worker가 죽으면 다시 만든다.
4. 창을 닫는 순간의 자동 저장만 Sync IPC로 main에서 바로 처리한다.
5. 모든 창이 닫히면 앱이 종료된다.

## 보안 설정

`contextIsolation`, `sandbox`, `nodeIntegration: false`, CSP `default-src 'self'`. 새 창과 Page 이동은 막고, IPC는 앱의 `index.html`에서 온 것만 처리한다. Local HTTP Server는 없다.

## Build 구성

명령은 [Build](guide/build.md)와 [Packaging](guide/packaging.md)에 있다. 여기는 동작 방식이다.

**TypeScript** (`build:ts`): main, Backend, Test는 CommonJS(`dist/node/`), 화면은 ES Module(`dist/web/`)로 Compile한다.

**Addon** (`build:addon`, `scripts/build-addon.mjs`)

- node-gyp의 출력 Directory는 `native/build/`로 고정되어 있어, 끝나면 `native/build-<platform>-<arch>/`로 옮긴다. 앱은 자기 Platform의 Directory에서 찾는다. Node-API라서 Node와 Electron이 같은 Binary를 쓴다.
- Linux에서 다른 CPU용은 `PATH`의 Cross Compiler로, Windows용은 MinGW로 만든다(`scripts/build-addon-win.sh`).
- Windows에서 `clang-sdk`와 `mingw`는 node-gyp로 Node Header만 받고 Compiler를 직접 부른다. MinGW Build와 이 둘은 Node-API 함수를 Addon을 불러온 프로그램(`clockcfg.exe`)에서 찾는다(`native/mingw_host.c`).
- `clang-sdk`에는 Visual C++의 C Runtime이 없어 필요한 만큼을 `native/winsdk/`가 대신한다(Simulator의 `clk_sim/winsdk/`에서 가져옴).
- `msvc`는 해당 CPU용 Compiler가 있는 Visual Studio를 고른다. `npm_config_msvs_version`으로 직접 지정할 수 있다.

**Package** (`package`, `src/tools/package.ts`)

- 앱은 `resources/app/`에 Repository와 같은 구조로 들어가므로 경로 계산이 같다. Test와 개발용 파일은 넣지 않는다.
- Linux에서 만드는 이 PC용 `.deb`는 `node_modules`의 Electron을, 나머지는 같은 Version을 받아 Checksum을 확인하고 쓴다.
- `.deb`는 `dpkg-deb`로, `.zip`은 Linux에서는 `zip`/`unzip`, Windows에서는 기본으로 있는 `tar.exe`로 만든다. `.deb`에 적는 glibc Version은 Addon을 Build한 PC에 따라 정해진다.
- `clockcfg.exe`의 Icon과 Version 정보는 `resedit`으로 바꾼다. Icon은 그림(`packaging/clockcfg.svg`)을 바꿨을 때만 `npx electron scripts/make-icon.cjs`로 다시 만든다. 화면이 없는 Linux에서는 `--ozone-platform=headless`를 붙인다.

**GUI Test** (`test:gui`, `src/gui/`)

- `app.ts`가 Chromium Debugging Pipe(`--remote-debugging-pipe`)로 키와 Mouse를 보내고 화면을 읽으므로 추가 Package가 없다. Test마다 앱과 Data Directory가 따로이고 사용자의 Project를 건드리지 않는다. Linux에서는 화면 없이 돈다.
- `libraries.test.ts`는 `chips/`와 Library가 있는 모든 Chip을 검사하고, 없으면 건너뛴다. 나머지는 Repository의 예제 Chip과 Built-in Model만 쓴다.
- 실패하면 그 순간의 화면을 임시 Directory에 PNG로 남기고 경로를 출력한다. Page의 Exception이나 `console.error`도 실패다.
- Windows용을 Linux에서 검사하려면 Wine 12 이상에서 `CLOCKCFG_APP`과 `CLOCKCFG_APP_ARGS="--no-sandbox --disable-gpu"`를 준다. Wine 10에서는 Electron이 창을 만들지 못하고 멈춘다.

## 현재 한계

- RCC 초기화 코드 생성이 없다.
- chipgen으로 생성한 Chip 정의에는 Register와 Node 한계가 없다.
- 설치 파일은 Linux용 `.deb`와 Windows용 `.zip`이다. macOS용은 없다.
- Platform마다 확인한 범위가 다르다([확인한 환경](guide/build.md#확인한-환경)). macOS에서는 실행하지 않았다.
