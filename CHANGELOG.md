# 변경 내역

## 0.3.7 (2026-12-27)

- 문서의 기술 용어를 영문으로 통일하고 문장을 `~이다/~한다` 체로 바꿨다. 프로그램의 동작은 0.3.6과 같다.

## 0.3.6 (2026-12-27)

- Windows에서 Drive 글자가 소문자인 경로(`c:\…`)로 실행해도 화면이 열린다. 전에는 `failed to load: forbidden`만 나왔다.

## 0.3.5 (2026-12-27)

- Windows에서 Visual Studio 없이 Build할 수 있다. LLVM과 Windows SDK(`clang-sdk`) 또는 MinGW-w64(`mingw`)를 쓴다.

## 0.3.4 (2026-12-27)

- **STM32MP25**: Chip Library를 초기화하면 External Clock(`audioclk`, `spdifrx_symb`)의 주파수도 처음 값으로 돌아온다. 전에는 마지막으로 설정한 값이 남았다.

## 0.3.3 (2026-12-27)

- **SAMA7G5와 STM32MP25**: 두 Chip의 Clock Tree와 기본 설정을 쓸 수 있다.
- **끌 수 있는 Oscillator**: Oscillator를 Clock Source와 Switch로 나누어 보여 주고, 켜고 끌 수 있다.
- Memory Image나 Compare의 Register 순서에 담을 수 없는 설정이 있으면 `Not complete`로 시작하는 안내가 나온다.
- **ARM64 Linux용 Package**: `arm64` `.deb`를 만들 수 있다. Linux 한 대에서 Linux와 Windows의 x64, arm64 Package를 모두 만든다.

## 0.3.2 (2026-12-27)

- **ARM64 Windows용 Package**: x64와 따로 `win-arm64` `.zip`을 만들 수 있다. Windows에서도 Package를 만들 수 있다.

## 0.3.1 (2026-12-26)

- Windows의 `clockcfg.exe`에 전용 Icon이 있다. 파일 속성과 작업 관리자에도 Electron 대신 `Clock Configuration`과 이 프로그램의 Version이 나온다.

## 0.3.0 (2026-12-26)

- **Windows용 Package**: 압축을 풀어 바로 실행하는 `.zip`(64-bit Windows 10 이상). Chip Library도 함께 들어 있어 Linux와 같은 값을 계산한다.
- `con`, `nul`처럼 Windows가 파일 이름으로 쓰지 못하는 Project 이름은 받지 않는다.

## 0.2.1 (2026-12-26)

- 창 제목에 Version이 나온다(`Clock Configuration 0.2.1`).

## 0.2.0 (2026-12-26)

- **Clock 고정**: Detail Panel의 **Pin**으로 자주 보는 Clock을 Summary 맨 위에 둔다. Panel을 Scroll해도 화면에 남고, 다음에 실행할 때도 그대로다.
- **Summary**: 이름을 누르면 그 Node로 이동한다. 꺼진 Clock은 `off`로, 오류가 있는 Clock은 빨간색으로 나온다.
- **Compare 결과를 CSV로 저장**: 다른 설정과 달라진 Clock을 표 하나로 저장한다.
- **전체 Clock 목록을 CSV로 저장**: Tree 화면의 **Save CSV**. Source, 상태, 주파수, Divider, PLL Ratio, 허용 범위, 오류가 들어간다.
- 창이 좁을 때 Tree의 Button 글자가 두 줄로 꺾이지 않는다.

## 0.1.0 (2026-12-26)

- 처음 만든 설치 파일(`.deb`)이다.
