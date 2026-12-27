# 실행

## 소스에서 실행

[빌드](build.md)를 한 번 한 뒤:

```sh
npm start
```

## 패키지로 실행

Node.js나 컴파일러가 필요 없습니다. 만드는 방법은 [패키징](packaging.md)에 있습니다.

### Windows

1. PC에 맞는 `.zip`을 고릅니다: 보통 `win-x64`, ARM PC는 `win-arm64`.
2. 압축을 풉니다.
3. `clockcfg\clockcfg.exe`를 실행합니다.
4. SmartScreen 경고가 나오면 **추가 정보 → 실행**을 누릅니다. 서명하지 않은 프로그램이라 처음 한 번 나옵니다.

- **업데이트**: 이전 폴더를 지우고 새로 풉니다. 저장한 프로젝트는 남습니다.
- 설치나 관리자 권한은 필요 없습니다. 64비트 Windows 10 이상이 필요합니다.

### Linux

```sh
sudo apt install ./clockcfg_*.deb
clockcfg
```

앱 목록의 **Clock Configuration**으로도 실행합니다.

- **업데이트**: 새 `.deb`를 같은 방법으로 설치합니다.
- **제거**: `sudo apt remove clockcfg`. 저장한 프로젝트는 남습니다.

## 데이터 위치

저장한 프로젝트(`projects/`)와 노드 배치(`layouts/`)가 있는 곳입니다.

| 실행 방법 | 위치 |
|---|---|
| 소스 | 저장소 루트 (git 제외) |
| Windows 패키지 | `%APPDATA%\clockcfg\` |
| Linux 패키지 | `~/.config/clockcfg/` |

## 환경 변수

| 변수 | 바꾸는 것 | 기본값 |
|---|---|---|
| `CLOCKCFG_DATA` | 데이터 위치 | 위의 표 |
| `CLOCKCFG_CHIPS` | 칩 정의 디렉터리 | `chips/` |
| `CLOCKCFG_DRIVERS` | clk_sim 라이브러리 디렉터리 | `prebuilt/lib/<OS>-<CPU>/` |

```powershell
$env:CLOCKCFG_DATA = 'D:\clock-data'; npm start    # PowerShell
```

```sh
CLOCKCFG_DATA=~/clock-data npm start               # Linux
```

---

다음: [사용법](usage.md)
