# 빌드

먼저 [환경을 구성](setup.md)합니다. 명령은 모두 저장소 루트에서 실행하고, OS와 관계없이 같습니다.

## 처음 한 번

```sh
npm install
npm run build
npm test
npm start
```

`npm test`가 `fail 0`으로 끝나고 창이 뜨면 정상입니다.

## 고친 뒤 다시 빌드

| 고친 것 | 실행할 것 |
|---|---|
| `src/`, `renderer/` | `npm start` (TypeScript는 자동으로 컴파일) |
| `native/` | `npm run build` |
| `chips/`의 YAML | 없음. 다음 계산부터 반영 |
| `prebuilt/lib/`의 라이브러리 | `npm run chipgen -- <칩>` 후 `npm start` |
| `package.json`의 패키지 | `npm install` |

## 다른 CPU용 애드온

애드온은 clk_sim 라이브러리를 부르는 작은 C 모듈이고 OS와 CPU마다 따로 있습니다.

```sh
npm run build:addon                 # 이 PC용
npm run build:addon x64 arm64       # 이 OS의 x64와 ARM64
npm run build:all                   # 위와 같고 TypeScript까지
npm run build:addon all             # 이 OS에서 만들 수 있는 것 모두
npm run build:addon linux-arm64     # OS까지 지정 (Linux에서 교차 컴파일)
```

결과는 `native/build-<OS>-<CPU>/Release/clk_sim_addon.node`입니다. 폴더가 나뉘어 있어 서로 덮어쓰지 않습니다.

## Windows의 컴파일러 고르기

자동으로 `msvc` → `clang-sdk` → `mingw` 순서로 찾습니다. 직접 고르려면 이름을 붙입니다.

```powershell
npm run build:addon clang-sdk
npm run build:addon x64 arm64 mingw
```

## 테스트와 검사

```sh
npm test             # 계산, 칩 정의, 라이브러리
npm run test:gui     # 실제 앱을 띄워 화면 검사. Windows에서는 창이 잠깐씩 보임
npm run lint         # 코드 스타일. 고치려면 npm run format
```

- `chips/`와 라이브러리가 있는 모든 칩을 함께 검사합니다.
- GUI 테스트가 `EBUSY`나 `EPERM`으로 실패하면 하나씩 실행합니다.

    ```sh
    npm run build:ts
    node --test --test-concurrency=1 dist/node/gui/*.test.js
    ```

## 확인한 환경

| 환경 | 확인한 것 |
|---|---|
| Windows 11 ARM64, `msvc` | 빌드, 테스트, 패키지, 화면 (x64는 에뮬레이션) |
| Windows 11 ARM64, `clang-sdk`와 `mingw`(MSYS2) | 빌드, `npm test` |
| Linux | 빌드, 테스트, `.deb` 설치와 실행 (Ubuntu 22.04, 24.04) |
| Linux에서 만든 `linux-arm64`, `win32-x64` | QEMU와 Wine에서 계산 결과만 |
| Linux에서 만든 `win32-arm64`, llvm-mingw, macOS | 확인하지 않음 |

---

다음: [실행](run.md) · [패키징](packaging.md) · 막히면 [문제 해결](troubleshooting.md)
