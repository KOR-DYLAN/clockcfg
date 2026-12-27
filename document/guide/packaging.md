# 패키징과 릴리스

Node.js나 소스 없이 쓸 수 있는 설치 파일을 만듭니다. 결과는 `release/`에 생깁니다.

> **`with-chips` 패키지에는 이 PC의 `chips/`와 칩 라이브러리가 그대로 들어갑니다.** 받아도 되는 사람에게만 주고 공개된 곳에 올리지 마세요. 공개용은 `--no-chips`로 만듭니다.

## 만들 수 있는 것

| 이름 | 파일 | Windows에서 | Linux에서 |
|---|---|:-:|:-:|
| `win32-x64` | `clockcfg_<버전>_win-x64_*.zip` | O | O |
| `win32-arm64` | `clockcfg_<버전>_win-arm64_*.zip` | O | O |
| `linux-x64` | `clockcfg_<버전>_amd64_*.deb` | | O |
| `linux-arm64` | `clockcfg_<버전>_arm64_*.deb` | | O |

## Windows에서

```powershell
npm run build:all
npm run package x64 arm64
```

## Linux에서

```sh
npm run build:addon -- all     # 교차 컴파일러 필요: 환경 구성 참고
npm run package -- all
```

이 PC용만 만들 때는 `npm run build && npm run package`입니다. 교차 컴파일러는 [환경 구성](setup.md#linux-debian-ubuntu)에 있습니다.

## 옵션

```sh
npm run package                              # 이 PC용만
npm run package -- linux-arm64 win32-x64     # 골라서
npm run package -- x64 arm64 --no-chips      # 예제 칩만: *_example-only.*
```

- PowerShell에서 `--no-chips`가 전달되지 않으면 `npm.cmd run package -- x64 --no-chips`로 실행합니다.
- 다른 OS나 CPU용 Electron(각각 100 MB 이상)은 처음 한 번 내려받아 `node_modules/.cache/`에 보관합니다.
- 그 플랫폼의 라이브러리가 없는 칩은 내장 모델로 계산합니다. 만들 때 `No library for …`로 알려 줍니다.

## 만든 패키지 검사

압축을 풀고 GUI 테스트를 그 앱으로 실행합니다.

```powershell
tar -xf release\clockcfg_<버전>_win-x64_with-chips.zip -C <빈 폴더>
$env:CLOCKCFG_APP = '<빈 폴더>\clockcfg\clockcfg.exe'
npm run test:gui
Remove-Item Env:CLOCKCFG_APP
```

```sh
dpkg-deb -x release/clockcfg_<버전>_amd64_with-chips.deb <빈 폴더>
CLOCKCFG_APP=<빈 폴더>/opt/clockcfg/clockcfg npm run test:gui
```

## 새 버전 내기

1. 번호를 올립니다.

    ```sh
    npm version <버전> --no-git-tag-version
    ```

2. [CHANGELOG.md](../../CHANGELOG.md) 맨 위에 `## <버전> (<날짜>)`와 바뀐 점을 적습니다.
3. 검사합니다: `npm run lint`, `npm test`, `npm run test:gui`
4. 커밋하고 푸시합니다.

    ```sh
    git commit -am "version <버전>"
    git push
    ```

5. 패키지를 만듭니다. 파일 이름의 버전은 `package.json`에서 옵니다.
