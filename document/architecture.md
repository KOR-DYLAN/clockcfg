# 전체 구조

## 구성

```
 ┌─ 화면 (renderer) ─────┐        ┌─ main ─────┐        ┌─ worker ───────────────┐
 │ src/renderer/*.ts     │◄──────►│ src/main/  │◄──────►│ src/lib/backend.ts     │
 │  SVG 다이어그램, 입력 │ preload│ main.ts    │        │  ├ clock-model.ts      │
 └───────────────────────┘        └────────────┘        │  ├ solver.ts           │
                                                        │  ├ chip-loader.ts      │── chips/
                                                        │  └ driver.ts ─ addon ──┼── libclk_sim_<칩셋>.so
                                                        └────────────────────────┘── projects/, layouts/
```

원칙: **규칙과 계산은 `src/lib/`(과 칩셋 드라이버)에만 두고, 화면은 표시와 입력만 맡습니다.**

**칩셋에 의존하는 것은 데이터(`chips/`, `prebuilt/lib/`)에만 둡니다.** `src/`에는 칩셋·시트·클럭 이름을 조건으로 쓰는 코드가 없고, 테스트가 칩 이름을 검사합니다.

## 모듈

| 모듈 | 파일 | 역할 |
|---|---|---|
| 평가기 | `src/lib/clock-model.ts` | 칩 정의와 상태로 주파수·오류·레지스터를 계산. I/O 없음 |
| 솔버 | `src/lib/solver.ts` | 목표 주파수를 만족하는 설정 탐색([solver.md](solver.md)) |
| 칩 로더 | `src/lib/chip-loader.ts` | `chips/<칩>/`의 YAML을 합치고 검증, 파일이 바뀌면 다시 읽음 |
| 드라이버 호스트 | `src/lib/driver*.ts`, `src/lib/clk-sim.ts`, `native/clk_sim_addon.c` | clk_sim 라이브러리 로드와 호출([driver-api.md](driver-api.md)). 애드온은 함수 표와 프로세스 전역 lock만 노출함 |
| 클럭 구조 | `src/shared/structure.ts` | PLL 셀, 클럭 묶음을 노드의 종류와 연결로 판단. 생성기와 화면이 같이 씀 |
| 레지스터 순서 | `src/lib/register-sequence.ts`, `src/shared/register-format.ts` | 클럭 설정에 필요한 레지스터 쓰기 순서와 도구별 표기 |
| 칩 정의 생성 | `src/tools/chipgen.ts`, `src/tools/chipgen/` | clk_sim 라이브러리에서 `chips/<칩>/` 생성 |
| 백엔드 | `src/lib/backend.ts` | 요청 → 응답([api.md](api.md)), 프로젝트·레이아웃 파일 |
| 앱 | `src/main/` | 창, IPC, 백엔드 worker |
| 화면 | `renderer/` | 다이어그램과 패널 |

`src/lib/`은 Electron을 모릅니다. 그래서 테스트는 `node --test`로 바로 돌립니다.

## 실행 흐름

1. `src/main/main.ts`가 worker를 만들고 `renderer/index.html`을 창에 엽니다.
2. 페이지는 `window.clk.request(method, route, body)` 하나로만 백엔드를 부릅니다(`src/main/preload.ts`).
3. main은 요청을 worker로 넘깁니다. 솔버가 오래 걸려도 창이 멈추지 않습니다. worker가 죽으면 다시 만듭니다.
4. 창을 닫는 순간의 자동 저장만 동기 IPC로 main에서 바로 처리합니다.
5. 모든 창이 닫히면 앱이 종료됩니다.

## 보안 설정

`contextIsolation`, `sandbox`, `nodeIntegration: false`, CSP `default-src 'self'`. 새 창과 페이지 이동은 막고, IPC는 앱의 `index.html`에서 온 것만 처리합니다. 로컬 HTTP 서버는 없습니다.

## 빌드 구성

명령은 [빌드](guide/build.md)와 [패키징](guide/packaging.md)에 있습니다. 여기는 동작 방식입니다.

**TypeScript** (`build:ts`): main, 백엔드, 테스트는 CommonJS(`dist/node/`), 화면은 ES 모듈(`dist/web/`)로 컴파일합니다.

**애드온** (`build:addon`, `scripts/build-addon.mjs`)

- node-gyp의 출력 폴더는 `native/build/`로 고정되어 있어, 끝나면 `native/build-<platform>-<arch>/`로 옮깁니다. 앱은 자기 플랫폼의 폴더에서 찾습니다. Node-API라서 Node와 Electron이 같은 바이너리를 씁니다.
- Linux에서 다른 CPU용은 `PATH`의 교차 컴파일러로, Windows용은 MinGW로 만듭니다(`scripts/build-addon-win.sh`).
- Windows에서 `clang-sdk`와 `mingw`는 node-gyp로 Node 헤더만 받고 컴파일러를 직접 부릅니다. MinGW 빌드와 이 둘은 Node-API 함수를 애드온을 불러온 프로그램(`clockcfg.exe`)에서 찾습니다(`native/mingw_host.c`).
- `clang-sdk`에는 Visual C++의 C 런타임이 없어 필요한 만큼을 `native/winsdk/`가 대신합니다(시뮬레이터의 `clk_sim/winsdk/`에서 가져옴).
- `msvc`는 해당 CPU용 컴파일러가 있는 Visual Studio를 고릅니다. `npm_config_msvs_version`으로 직접 지정할 수 있습니다.

**패키지** (`package`, `src/tools/package.ts`)

- 앱은 `resources/app/`에 저장소와 같은 구조로 들어가므로 경로 계산이 같습니다. 테스트와 개발용 파일은 넣지 않습니다.
- Linux에서 만드는 이 PC용 `.deb`는 `node_modules`의 Electron을, 나머지는 같은 버전을 받아 체크섬을 확인하고 씁니다.
- `.deb`는 `dpkg-deb`로, `.zip`은 Linux에서는 `zip`/`unzip`, Windows에서는 기본으로 있는 `tar.exe`로 만듭니다. `.deb`에 적는 glibc 버전은 애드온을 빌드한 PC에 따라 정해집니다.
- `clockcfg.exe`의 아이콘과 버전 정보는 `resedit`으로 바꿉니다. 아이콘은 그림(`packaging/clockcfg.svg`)을 바꿨을 때만 `npx electron scripts/make-icon.cjs`로 다시 만듭니다. 화면이 없는 Linux에서는 `--ozone-platform=headless`를 붙입니다.

**GUI 테스트** (`test:gui`, `src/gui/`)

- `app.ts`가 Chromium 디버깅 파이프(`--remote-debugging-pipe`)로 키와 마우스를 보내고 화면을 읽으므로 추가 패키지가 없습니다. 테스트마다 앱과 데이터 디렉터리가 따로이고 사용자의 프로젝트를 건드리지 않습니다. Linux에서는 화면 없이 돕니다.
- `libraries.test.ts`는 `chips/`와 라이브러리가 있는 모든 칩을 검사하고, 없으면 건너뜁니다. 나머지는 저장소의 예제 칩과 내장 평가기만 씁니다.
- 실패하면 그 순간의 화면을 임시 디렉터리에 PNG로 남기고 경로를 출력합니다. 페이지의 예외나 `console.error`도 실패입니다.
- Windows용을 Linux에서 검사하려면 Wine 12 이상에서 `CLOCKCFG_APP`과 `CLOCKCFG_APP_ARGS="--no-sandbox --disable-gpu"`를 줍니다. Wine 10에서는 Electron이 창을 만들지 못하고 멈춥니다.

## 현재 한계

- RCC 초기화 코드 생성이 없습니다.
- chipgen으로 생성한 칩 정의에는 레지스터와 노드 한계가 없습니다.
- 설치 파일은 Linux용 `.deb`와 Windows용 `.zip`입니다. macOS용은 없습니다.
- 플랫폼마다 확인한 범위가 다릅니다([확인한 환경](guide/build.md#확인한-환경)). macOS에서는 실행하지 않았습니다.
