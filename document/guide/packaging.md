# Packaging과 Release

Node.js나 Source 없이 쓸 수 있는 설치 파일을 만든다. 결과는 `release/`에 생긴다.

> **`with-chips` Package에는 이 PC의 `chips/`와 Chip Library가 그대로 들어간다.** 받아도 되는 사람에게만 주고 공개된 곳에 올리지 않는다. 공개용은 `--no-chips`로 만든다.

## 만들 수 있는 것

| 이름 | 파일 | Windows에서 | Linux에서 |
|---|---|:-:|:-:|
| `win32-x64` | `clockcfg_<version>_win-x64_*.zip` | O | O |
| `win32-arm64` | `clockcfg_<version>_win-arm64_*.zip` | O | O |
| `linux-x64` | `clockcfg_<version>_amd64_*.deb` | | O |
| `linux-arm64` | `clockcfg_<version>_arm64_*.deb` | | O |

## Windows에서

```powershell
npm run build:all
npm run package x64 arm64
```

## Linux에서

```sh
npm run build:addon -- all     # Cross Compiler 필요: 환경 구성 참고
npm run package -- all
```

이 PC용만 만들 때는 `npm run build && npm run package`이다. Cross Compiler는 [환경 구성](setup.md#linux-debian-ubuntu)에 있다.

## Option

```sh
npm run package                              # 이 PC용만
npm run package -- linux-arm64 win32-x64     # 골라서
npm run package -- x64 arm64 --no-chips      # 예제 Chip만: *_example-only.*
```

- PowerShell에서 `--no-chips`가 전달되지 않으면 `npm.cmd run package -- x64 --no-chips`로 실행한다.
- 다른 OS나 CPU용 Electron(각각 100 MB 이상)은 처음 한 번 내려받아 `node_modules/.cache/`에 보관한다.
- 그 Platform의 Library가 없는 Chip은 Built-in Model로 계산한다. 만들 때 `No library for …`로 알려 준다.

## 만든 Package 검사

압축을 풀고 GUI Test를 그 앱으로 실행한다.

```powershell
tar -xf release\clockcfg_<version>_win-x64_with-chips.zip -C <empty-dir>
$env:CLOCKCFG_APP = '<empty-dir>\clockcfg\clockcfg.exe'
npm run test:gui
Remove-Item Env:CLOCKCFG_APP
```

```sh
dpkg-deb -x release/clockcfg_<version>_amd64_with-chips.deb <empty-dir>
CLOCKCFG_APP=<empty-dir>/opt/clockcfg/clockcfg npm run test:gui
```

## 새 Version 내기

1. 번호를 올린다.

    ```sh
    npm version <version> --no-git-tag-version
    ```

2. [CHANGELOG.md](../../CHANGELOG.md) 맨 위에 `## <version> (<date>)`와 바뀐 점을 적는다.
3. 검사한다: `npm run lint`, `npm test`, `npm run test:gui`
4. Commit하고 Push한다.

    ```sh
    git commit -am "version <version>"
    git push
    ```

5. Package를 만든다. 파일 이름의 Version은 `package.json`에서 온다.
