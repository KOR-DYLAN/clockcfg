# 문제 해결

## Build

| 증상 | 해결 |
|---|---|
| `npm.ps1 … 이 시스템에서 스크립트를 실행할 수 없으므로` | `npm.cmd`로 실행하거나 `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` |
| `node`나 `git`을 찾을 수 없음 | 설치한 뒤 Terminal을 새로 연다 |
| `MSB8020` … build tools cannot be found | 그 CPU용 MSVC가 없다. Visual Studio Installer에서 추가하거나 `npm run build:addon clang-sdk` ([환경 구성](setup.md#2-compiler-셋-중-하나)) |
| Python을 찾을 수 없음 | `msvc`와 Linux에서만 필요하다. Python 3을 설치하거나 `clang-sdk`를 쓴다 |
| `no compiler for arm64 in the PATH` | 메시지에 나온 `apt install` 명령을 실행한다 |
| `node_api.h is not in /usr/include/node` | Linux에서 Windows용을 만들 때다. `NODE_INCLUDE=<node-dir>/include/node`를 지정한다 |
| `clang-sdk`에서만 선언이나 Symbol이 없다는 오류 | Addon이 새 C 함수를 썼다. `native/winsdk/`에 추가한다 |

## 실행

| 증상 | 해결 |
|---|---|
| Addon을 찾을 수 없다는 경고, Built-in Model로 계산 | `npm run build`. Node.js를 x64와 ARM64 사이에서 바꿨으면 다시 Build해야 한다 |
| `clk_sim library '…' not found` | `prebuilt/lib/<OS>-<CPU>/`에 이 PC용 Library가 있는지 확인한다. x64와 ARM64는 바꿔 쓸 수 없다 |
| `no chip descriptions in chips/` | `npm run chipgen` |
| SmartScreen 경고 | **추가 정보 → 실행** |

## Test

| 증상 | 해결 |
|---|---|
| GUI Test가 `EBUSY`, `EPERM`으로 실패 | [하나씩 실행](build.md#test와-검사)한다 |
| Library Test를 건너뜀 | 지금 쓰는 Node.js의 CPU용 Library가 없다 |
| 새 Chip에서 PLL, rate Test만 실패 | [Preset](new-chip.md#5-preset)이 없거나, 끈 PLL의 Reference Clock이 꺼진 Oscillator를 가리킨다 |
| `chipgen: defaults: set_enable(…): timed out` | Preset의 순서나 형식이 틀렸다. 주파수가 String이 아닌지, 입력 Clock이 먼저 켜지는지 본다 |

## Packaging

| 증상 | 해결 |
|---|---|
| `… is missing` / `is older than its source` | 메시지에 나온 `npm run build:addon …`을 먼저 실행한다 |
| `unknown option`, 또는 `--no-chips`가 무시됨 | PowerShell에서는 `npm.cmd run package -- …` |
| `a .deb can only be made on Linux` | WSL이나 Linux에서 만든다 |
| `No library for …` | Package는 만들어지지만 그 Chip은 Built-in Model로 계산한다. Library를 넣고 다시 만든다 |
