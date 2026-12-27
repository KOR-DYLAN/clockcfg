# 환경 구성

Source에서 Build하는 PC에 한 번만 하면 된다. Package를 받아 쓰기만 하는 PC에는 필요 없다.

| 공통 | Version |
|---|---|
| Git | 아무 Version |
| Node.js (npm 포함) | 22 이상 |
| C Compiler | OS별로 아래 참고 |

## Windows

### 1. Git과 Node.js

```powershell
winget install Git.Git
winget install OpenJS.NodeJS.LTS
```

### 2. Compiler: 셋 중 하나

| | 방법 | 이럴 때 |
|---|---|---|
| **A** | LLVM + Windows SDK (`clang-sdk`) | 가장 간단. Visual Studio 없이 x64와 ARM64 둘 다 |
| **B** | Visual Studio (`msvc`) | 이미 쓰고 있거나, 배포할 Package를 만들 때 |
| **C** | MSYS2 (`mingw`) | Windows SDK도 설치하고 싶지 않을 때 |

여러 개가 있으면 B → A → C 순서로 찾아 쓴다.

**A. LLVM + Windows SDK**

```powershell
winget install LLVM.LLVM Microsoft.WindowsSDK.10.0.26100
```

**B. Visual Studio Build Tools**

```powershell
winget install Python.Python.3.13
winget install Microsoft.VisualStudio.BuildTools
```

Visual Studio Installer에서 다음을 고른다.

- Workload: **C++를 사용한 데스크톱 개발**
- ARM64용도 만들려면 개별 구성 요소: **MSVC ARM64 빌드 도구**

**C. MSYS2**

```powershell
winget install MSYS2.MSYS2
C:\msys64\usr\bin\pacman.exe -S mingw-w64-ucrt-x86_64-gcc        # x64용
C:\msys64\usr\bin\pacman.exe -S mingw-w64-clang-aarch64-clang    # ARM64용
```

`C:\msys64`가 아닌 곳에 설치했으면 환경 변수 `MSYS2_ROOT`에 그 경로를 넣는다.

### 3. 확인

**Terminal을 새로 열고** 실행한다.

```powershell
git --version
node --version    # v22 이상
```

## Linux (Debian, Ubuntu)

```sh
sudo apt install git build-essential python3
node --version    # v22 이상이어야 함
```

Node.js가 없거나 낮으면 [nodejs.org](https://nodejs.org/)의 안내대로 설치한다. WSL에서는 WSLg가 있으면 창이 그대로 뜬다.

다른 CPU나 Windows용까지 만들 때만 추가한다.

| 만들 것 | 설치 |
|---|---|
| `linux-arm64` | `sudo apt install g++-aarch64-linux-gnu` |
| `linux-x64` (ARM64 PC에서) | `sudo apt install g++-x86-64-linux-gnu` |
| `win32-x64` | `sudo apt install gcc-mingw-w64-x86-64 zip unzip` |
| `win32-arm64` | [llvm-mingw](https://github.com/mstorsjo/llvm-mingw)를 풀어 `bin`을 `PATH`에 추가, `zip`과 `unzip` |

## macOS

`xcode-select --install`. Build와 실행을 확인하지 않았고 Package도 만들 수 없다.

## Chip Library를 직접 Build할 때

SAMA7G5와 STM32MP25의 Library는 Repository에 들어 있다. Chip을 추가하거나 Driver를 고칠 때만 [clock_simulator](https://github.com/KOR-DYLAN/clock_simulator)를 나란히 받고, 그 Repository의 `document/setup.md`를 따른다.

```
workspace/
├── clockcfg/
└── clock_simulator/
```

---

다음: [Build](build.md)
