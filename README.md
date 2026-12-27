# clockcfg

STM32CubeMX의 **Clock Configuration** 화면과 같은 방식으로, 칩의 클럭 트리를 다이어그램으로 보여 주고 설정값을 바꿔 가며 각 노드의 주파수와 제약 위반을 확인하는 도구입니다.

- **Electron** 데스크톱 앱. 화면(SVG 다이어그램)과 계산·검증·솔버 모두 TypeScript(`src/`)입니다.
- **칩셋 드라이버**: 칩별 동작은 clk_sim 시뮬레이터 라이브러리(`prebuilt/lib/`)가 맡고, 작은 Node-API 애드온(`native/`)이 불러 씁니다.
- **레이아웃 편집**: 노드를 드래그해서 배치를 바꾸고 저장할 수 있습니다.

> 저장소에 없는 칩 정의는 clk_sim 라이브러리를 넣고 `npm run chipgen`으로 생성하거나([driver-api.md](document/driver-api.md)), YAML로 직접 작성해([clock-model.md](document/clock-model.md)) `chips/<칩>/`에 둡니다.

## 기능

- 클럭 소스 → PLL → mux → 분주 → gate 클럭 트리 표시
- 종류별 노드 모양: 발진기, PLL, mux(입력 줄을 클릭해 선택), 분주(÷), 체배(×), 게이트 스위치, PLL 묶음 상자
- **포트 표시**: 발진기처럼 여러 곳에서 쓰는 클럭은 선을 긋지 않고 이름표(`HSE 8 MHz`)로 가리킵니다. 노드마다 켜고 끌 수 있습니다
- mux 선택, 분주/체배 값, 소스·PLL 주파수 입력
- 노드별 주파수 계산, 한도 초과·허용되지 않는 값 검출(빨간 테두리와 오류 목록), flash wait state 계산
- clk_sim 칩은 주파수를 시뮬레이터에서 읽고, 시뮬레이터가 요청과 다른 값을 쓰면(반올림, 거부) Summary 아래에 note로 보여 줍니다
- **설정 비교(Compare)**: 현재 설정, 프로젝트, 프리셋, 메모리 덤프 중 둘을 골라 다른 설정과 달라지는 클럭을 나란히 보여 주고, 필요한 것만 가져옵니다. 결과는 복사하거나 CSV 파일로 저장할 수 있습니다
- **메모리 덤프**: 레지스터 덤프나 로그(주소, 값)에서 설정을 읽고(Load memory), 현재 설정을 레지스터 값으로 내보냅니다(Export memory)
- **목표 주파수 역산(Solve)**: "SYSCLK 168 MHz, USB 48 MHz"처럼 목표를 주면 한도를 지키는 PLL/분주 설정을 찾아 줍니다. 정확한 해가 없으면 가장 가까운 해를, 여러 해가 있으면 다른 클럭에 영향이 가장 적은 순으로 보여 줍니다. PLL은 그대로 두고는 정확히 맞출 수 없을 때만 바꿉니다
- **프로젝트 저장/불러오기**: 설정값을 이름을 붙여 저장하고 다시 열 수 있습니다(`projects/`). 값을 바꿀 때마다 마지막 상태가 자동 저장되어, 다시 실행해도 이어서 작업할 수 있습니다
- **프로젝트 파일 주고받기**: 설정을 파일로 내보내(Save as → Export file) 다른 PC나 동료가 열 수 있습니다(Open → Open file)
- 노드 위치 수동 편집(10px 스냅, Undo), 칩별 저장과 초기화
- 노드를 클릭하면 **상세 패널**에 주파수, **min/max 클럭**, 연결된 **레지스터**가 나타나고, 비트필드나 레지스터 전체 값(hex)을 직접 편집하면 다이어그램에 반영됩니다. 각 노드 카드에도 허용 클럭 범위가 표시됩니다
- **클럭 고정(Pin)**: 자주 보는 클럭을 Summary 맨 위에 고정해 두고, 다른 노드를 편집하면서 주파수를 지켜볼 수 있습니다
- **Space + 드래그**(또는 마우스 가운데 버튼)로 화면 이동 (draw.io와 같은 방식)
- **키보드**: 방향키로 노드 이동, Enter로 값 변경(게이트는 켜고 끄기), Esc로 돌아가기
- **노드 검색**(Ctrl+F): 이름의 일부만 입력하면 모든 시트에서 찾아 그 노드로 이동합니다
- **확대/축소**: Ctrl + 휠, Ctrl + `+`/`-`/`0`, 다이어그램 오른쪽 아래의 `− 100% + Fit`
- 노드를 선택하면 들어오고 나가는 연결(배선, 이름표, 반대쪽 노드)이 강조됩니다
- 시트는 노드 종류별 띠(Clock sources, PLLs, Dividers, Clock muxes …)로 나뉘고, 칩셋의 한 클럭(mux + 분주 + gate)은 한 세트로 묶여 보입니다
- **Tree**: 클럭 트리를 표로 보면서 편집합니다. 클럭을 다른 클럭 위로 **드래그해서 소스를 바꾸고**, 분주비, PLL 주파수와 비율, gate on/off를 줄에서 바로 바꿉니다. 이름 필터(Ctrl+F), 접기/펼치기, 텍스트 복사, 전체 클럭 목록을 CSV로 저장
- **Register sequence**: 고른 클럭을 설정하는 레지스터 쓰기 순서를 C, U-Boot, TRACE32, devmem, OpenOCD 등의 표기로 출력. **Compare**에서는 한 설정에서 다른 설정으로 가는 데 필요한 쓰기 전체를 안전한 순서로 출력
- 설정 **Undo/Redo** (Ctrl+Z, Ctrl+Y)
- **칩셋 독립**: 코드에 칩 이름이 없습니다. clk_sim 라이브러리를 넣고 `npm run chipgen`을 실행하면 새 칩이 추가됩니다
- 큰 칩을 **시트(탭)** 로 나눠서 보기. 다른 시트에서 오는 연결은 클릭하면 해당 노드로 이동하는 참조로 표시되고, 오류가 있는 시트의 탭에는 빨간 점이 표시됩니다

## 요구 사항

| 항목 | 버전 |
|---|---|
| Node.js | 22 이상 (npm 포함) |
| C 컴파일러 | C99 (GCC, Clang, MSVC 2019+) |
| Python 3, make | 애드온 빌드(node-gyp)에 필요. Windows에서는 Visual Studio로 빌드할 때만 Python이 필요 |

clk_sim 라이브러리는 빌드하지 않습니다. 시뮬레이터의 빌드 결과를 `prebuilt/`에 복사해 둡니다. 라이브러리는 플랫폼별로 `prebuilt/lib/<platform>-<arch>/`에 둡니다. 저장소에 없는 라이브러리는 직접 넣어야 합니다. 넣는 방법은 [driver-api.md](document/driver-api.md)를 참고하세요.

## 빌드와 실행

저장소 루트에서 실행합니다.

```
npm install        # Electron, TypeScript 설치
npm run build      # 애드온(native/build-<platform>-<arch>/), TypeScript(dist/)
npm run build:all  # 선택: 애드온을 x64와 arm64 둘 다 빌드
npm start          # TypeScript를 다시 컴파일하고 실행
npm test           # 선택: 테스트 (build 이후)
npm run test:gui   # 선택: 실제 앱을 띄워 화면을 검사 (build 이후)
npm run lint       # 선택: 코드 스타일 검사
npm run chipgen    # 선택: clk_sim 라이브러리에서 칩 정의 다시 생성 (chips/<칩>/을 덮어씀)
```

- Linux: `sudo apt install build-essential python3` (Debian/Ubuntu)
- WSL: WSLg가 있으면 그대로 창이 뜹니다.
- macOS: `xcode-select --install`
- Windows: 아래 셋 중 하나. 명령은 같습니다. 실행만 할 때는 아래의 Windows용 `.zip`이면 됩니다.

### Windows의 컴파일러

Visual Studio가 없어도 됩니다. 설치된 것을 표의 순서대로 찾아 씁니다.

| 이름 | 필요한 것 |
|---|---|
| `msvc` | Visual Studio나 Build Tools의 "C++를 사용한 데스크톱 개발" 워크로드와 Python 3. ARM64용은 개별 구성 요소의 MSVC ARM64 빌드 도구도 필요 |
| `clang-sdk` | LLVM과 Windows SDK: `winget install LLVM.LLVM Microsoft.WindowsSDK.10.0.26100` |
| `mingw` | MSYS2의 GCC나 clang(x64: `pacman -S mingw-w64-ucrt-x86_64-gcc`, ARM64: `pacman -S mingw-w64-clang-aarch64-clang`) 또는 llvm-mingw(`winget install MartinStorsjo.LLVM-MinGW.UCRT`) |

직접 고르려면 이름을 붙입니다.

```
npm run build:addon clang-sdk          # 이 PC의 CPU용
npm run build:addon x64 arm64 mingw    # 둘 다
```

- 애드온만 다시 만들 때의 명령입니다. TypeScript까지 하려면 이어서 `npm run build:ts`를 실행합니다.
- MSYS2가 `C:\msys64`에 없으면 환경 변수 `MSYS2_ROOT`로 알려 줍니다.
- Visual Studio가 여러 개면 해당 CPU용 컴파일러가 있는 것을 고릅니다(`npm_config_msvs_version`으로 직접 지정 가능).

> **검증 상태**: Linux에서 빌드와 테스트를 확인했습니다. 설치 파일은 Ubuntu 22.04, 24.04에서 설치와 실행을 확인했습니다. Linux에서 만든 `linux-arm64`와 `win32-x64`는 QEMU와 Wine에서 계산 결과가 `linux-x64`와 같은지 확인했고 화면은 보지 않았습니다. Linux에서 만든 `win32-arm64`는 실행해 보지 않았습니다. Windows 11 ARM64에서는 Visual Studio 2026으로 x64와 arm64를 빌드하고 패키지를 만들어 실행하는 것을 확인했습니다. `clang-sdk`와 `mingw`(MSYS2)로 만든 x64와 arm64 애드온은 `npm test`로 확인했습니다. macOS는 확인하지 않았습니다.

## 설치 파일

Node나 소스 없이 다른 PC에서 쓰려면 Linux용 `.deb`나 Windows용 `.zip`을 만듭니다. OS와 CPU마다 패키지가 하나씩이고, 만들 것을 이름으로 고릅니다.

| 이름 | 파일 | 만들 수 있는 곳 |
|---|---|---|
| `linux-x64` | `clockcfg_<버전>_amd64_*.deb` | Linux |
| `linux-arm64` | `clockcfg_<버전>_arm64_*.deb` | Linux |
| `win32-x64` | `clockcfg_<버전>_win-x64_*.zip` | Linux, Windows |
| `win32-arm64` | `clockcfg_<버전>_win-arm64_*.zip` | Linux, Windows |

```sh
npm run build:addon -- all                   # 애드온 소스가 바뀌었을 때만
npm run package -- all                       # 이 OS에서 만들 수 있는 것 모두
npm run package -- linux-arm64 win32-x64     # 고른 것만
```

이름을 쓰지 않으면 지금 쓰는 PC용만 만듭니다. Linux에서 다른 CPU나 Windows용 애드온을 만들려면 교차 컴파일러가 `PATH`에 있어야 합니다.

- `linux-arm64`: `sudo apt install g++-aarch64-linux-gnu`. Arm GNU Toolchain(`aarch64-none-linux-gnu-`)도 됩니다.
- `win32-x64`: `sudo apt install gcc-mingw-w64-x86-64`
- `win32-arm64`: [llvm-mingw](https://github.com/mstorsjo/llvm-mingw). x64용도 함께 들어 있습니다.

다른 PC용 Electron은 처음 만들 때 GitHub에서 내려받아(각각 100 MB 이상) 체크섬을 확인하고 `node_modules/.cache/`에 보관합니다. 해당 플랫폼의 칩 라이브러리가 없으면 그 칩은 내장 모델로 계산하며, 패키지를 만들 때 알려 줍니다.

### Linux

```sh
npm run package                 # release/clockcfg_<버전>_amd64_with-chips.deb
npm run package -- --no-chips   # 예제 칩만 넣은 *_example-only.deb
sudo apt install ./clockcfg_*.deb
```

- `with-chips`에는 이 PC의 `chips/`와 라이브러리가 그대로 들어갑니다. 받아도 되는 사람에게만 주고 공개된 곳에 올리지 마세요. `release/`는 git에서 제외됩니다.
- 설치하면 앱 목록의 **Clock Configuration**이나 `clockcfg` 명령으로 실행합니다. 프로젝트와 배치는 사용자별로 `~/.config/clockcfg/`에 저장되며, 앱을 지워도 남습니다.
- 필요한 glibc 버전은 애드온을 빌드한 PC에 따라 정해져 패키지에 기록됩니다.

### Windows

Windows에서 만들 때(x64와 arm64):

```sh
npm run build:all
npm run package x64 arm64                 # release/clockcfg_<버전>_win-x64_with-chips.zip, ..._win-arm64_...
npm run package x64 arm64 -- --no-chips   # 예제 칩만 넣은 *_example-only.zip
```

CPU를 쓰지 않으면 지금 쓰는 Node와 같은 것만 만듭니다. PowerShell에서 `--`가 전달되지 않으면 `npm.cmd`로 실행합니다.

Linux에서 만들 때는 `zip`과 `unzip`도 필요합니다(`sudo apt install zip unzip`).

- 칩 라이브러리는 CPU별로 `prebuilt/lib/win32-x64/`, `prebuilt/lib/win32-arm64/`의 `clk_sim_<칩>.dll`입니다. 만드는 방법은 [driver-api.md](document/driver-api.md)에 있습니다. DLL이 없는 칩은 내장 모델로 계산합니다.
- 쓰는 PC에서는 압축을 풀고 `clockcfg\clockcfg.exe`를 실행합니다. 설치나 관리자 권한은 필요 없습니다. 64비트 Windows 10 이상이 필요합니다.
- 서명하지 않은 프로그램이라 처음 실행할 때 SmartScreen 경고가 나올 수 있습니다. **추가 정보 → 실행**을 누릅니다.
- 프로젝트와 배치는 `%APPDATA%\clockcfg\`에 저장됩니다. 새 버전은 이전 폴더를 지우고 새로 풀면 되고, 저장한 프로젝트는 남습니다.

### 새 버전

- 새 버전은 `npm version <버전> --no-git-tag-version`으로 번호를 올리고 [CHANGELOG.md](CHANGELOG.md)에 바뀐 점을 적은 뒤 만듭니다. 설치된 PC에서는 같은 방법으로 덮어 설치하면 됩니다.

## 환경 변수

| 변수 | 설명 |
|---|---|
| `CLOCKCFG_DATA` | `projects/`, `layouts/`를 둘 디렉터리 (기본: 소스에서 실행하면 저장소, 패키징하면 사용자 데이터 폴더) |
| `CLOCKCFG_CHIPS` | 칩 정의를 찾는 디렉터리 (기본: `chips/`) |
| `CLOCKCFG_DRIVERS` | clk_sim 라이브러리를 찾는 디렉터리 (기본: `prebuilt/lib/<platform>-<arch>/`) |

## 디렉터리 구조

```
.
├── src/
│   ├── main/      Electron main, preload, 백엔드 worker
│   ├── lib/       평가기, 솔버, 칩 로더, 드라이버 호스트, 요청 처리
│   ├── renderer/  화면 로직
│   ├── shared/    양쪽이 쓰는 타입
│   ├── tools/     칩 정의 생성기 (chipgen)
│   └── test/      node:test 테스트
├── renderer/      index.html, style.css
├── native/        clk_sim 호출용 Node-API 애드온 (C)
├── packaging/     설치 파일에 넣는 아이콘과 메뉴 항목
├── prebuilt/      clk_sim 헤더(include/)와 플랫폼·칩셋별 라이브러리(lib/<platform>-<arch>/)
├── chips/         칩(chipset)별 디렉터리. 시트별 YAML과 기본 배치 layout.xml
├── layouts/       사용자가 저장한 노드 배치 (실행 중 생성, git 제외)
├── projects/      저장한 설정 파일 (실행 중 생성, git 제외)
├── release/       만든 설치 파일 (git 제외)
└── document/      구현 문서
```

## 문서

구현 방식은 [document/](document/)에 정리되어 있습니다.

- [architecture.md](document/architecture.md): 전체 구조, 데이터 흐름, 종료 감시
- [clock-model.md](document/clock-model.md): 칩 정의 형식과 계산 규칙, 칩 추가 방법
- [solver.md](document/solver.md): 목표 주파수 역산 솔버의 알고리즘과 한계
- [driver-api.md](document/driver-api.md): clk_sim 칩셋 드라이버 연동, 노드 대응, 칩 정의 생성
- [api.md](document/api.md): 화면과 백엔드 사이의 요청, 보안 설정
- [frontend.md](document/frontend.md): 화면 구성과 레이아웃 편집

## 코드 스타일

들여쓰기 space 4칸, `if` / `for` 본문은 항상 중괄호, 한 줄에 문장 하나입니다. TypeScript·CSS·JSON·YAML은 Prettier(`npm run format`)와 ESLint(`npm run lint`), C는 `.clang-format`을 따릅니다.
