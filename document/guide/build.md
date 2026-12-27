# Build

먼저 [환경을 구성](setup.md)한다. 명령은 모두 Repository Root에서 실행하고, OS와 관계없이 같다.

## 처음 한 번

```sh
npm install
npm run build
npm test
npm start
```

`npm test`가 `fail 0`으로 끝나고 창이 뜨면 정상이다.

## 고친 뒤 다시 Build

| 고친 것 | 실행할 것 |
|---|---|
| `src/`, `renderer/` | `npm start` (TypeScript는 자동으로 Compile) |
| `native/` | `npm run build` |
| `chips/`의 YAML | 없음. 다음 계산부터 반영 |
| `prebuilt/lib/`의 Library | `npm run chipgen -- <chip>` 후 `npm start` |
| `package.json`의 Package | `npm install` |

## 다른 CPU용 Addon

Addon은 clk_sim Library를 부르는 작은 C Module이고 OS와 CPU마다 따로 있다.

```sh
npm run build:addon                 # 이 PC용
npm run build:addon x64 arm64       # 이 OS의 x64와 ARM64
npm run build:all                   # 위와 같고 TypeScript까지
npm run build:addon all             # 이 OS에서 만들 수 있는 것 모두
npm run build:addon linux-arm64     # OS까지 지정 (Linux에서 Cross Compile)
```

결과는 `native/build-<OS>-<CPU>/Release/clk_sim_addon.node`이다. Directory가 나뉘어 있어 서로 덮어쓰지 않는다.

## Windows의 Compiler 고르기

자동으로 `msvc` → `clang-sdk` → `mingw` 순서로 찾는다. 직접 고르려면 이름을 붙인다.

```powershell
npm run build:addon clang-sdk
npm run build:addon x64 arm64 mingw
```

## Test와 검사

```sh
npm test             # 계산, Chip 정의, Library
npm run test:gui     # 실제 앱을 띄워 화면 검사. Windows에서는 창이 잠깐씩 보임
npm run lint         # Code Style. 고치려면 npm run format
```

- `chips/`와 Library가 있는 모든 Chip을 함께 검사한다.
- GUI Test가 `EBUSY`나 `EPERM`으로 실패하면 하나씩 실행한다.

    ```sh
    npm run build:ts
    node --test --test-concurrency=1 dist/node/gui/*.test.js
    ```

## 확인한 환경

| 환경 | 확인한 것 |
|---|---|
| Windows 11 ARM64, `msvc` | Build, Test, Package, 화면 (x64는 Emulation) |
| Windows 11 ARM64, `clang-sdk`와 `mingw`(MSYS2) | Build, `npm test` |
| Linux | Build, Test, `.deb` 설치와 실행 (Ubuntu 22.04, 24.04) |
| Linux에서 만든 `linux-arm64`, `win32-x64` | QEMU와 Wine에서 계산 결과만 |
| Linux에서 만든 `win32-arm64`, llvm-mingw, macOS | 확인하지 않음 |

---

다음: [실행](run.md) · [Packaging](packaging.md) · 막히면 [문제 해결](troubleshooting.md)
