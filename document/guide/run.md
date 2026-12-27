# 실행

## Source에서 실행

[Build](build.md)를 한 번 한 뒤:

```sh
npm start
```

## Package로 실행

Node.js나 Compiler가 필요 없다. 만드는 방법은 [Packaging](packaging.md)에 있다.

### Windows

1. PC에 맞는 `.zip`을 고른다: 보통 `win-x64`, ARM PC는 `win-arm64`.
2. 압축을 푼다.
3. `clockcfg\clockcfg.exe`를 실행한다.
4. SmartScreen 경고가 나오면 **추가 정보 → 실행**을 누른다. 서명하지 않은 프로그램이라 처음 한 번 나온다.

- **Update**: 이전 Directory를 지우고 새로 푼다. 저장한 Project는 남는다.
- 설치나 관리자 권한은 필요 없다. 64-bit Windows 10 이상이 필요하다.

### Linux

```sh
sudo apt install ./clockcfg_*.deb
clockcfg
```

앱 목록의 **Clock Configuration**으로도 실행한다.

- **Update**: 새 `.deb`를 같은 방법으로 설치한다.
- **제거**: `sudo apt remove clockcfg`. 저장한 Project는 남는다.

## Data 위치

저장한 Project(`projects/`)와 Node Layout(`layouts/`)가 있는 곳이다.

| 실행 방법 | 위치 |
|---|---|
| Source | Repository Root (git 제외) |
| Windows Package | `%APPDATA%\clockcfg\` |
| Linux Package | `~/.config/clockcfg/` |

## 환경 변수

| 변수 | 바꾸는 것 | 기본값 |
|---|---|---|
| `CLOCKCFG_DATA` | Data 위치 | 위의 표 |
| `CLOCKCFG_CHIPS` | Chip 정의 Directory | `chips/` |
| `CLOCKCFG_DRIVERS` | clk_sim Library Directory | `prebuilt/lib/<OS>-<CPU>/` |

```powershell
$env:CLOCKCFG_DATA = 'D:\clock-data'; npm start    # PowerShell
```

```sh
CLOCKCFG_DATA=~/clock-data npm start               # Linux
```

---

다음: [사용법](usage.md)
