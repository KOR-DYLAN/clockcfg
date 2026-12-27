# 새 칩셋 추가

clockcfg의 코드는 고치지 않습니다. **clock_simulator에서 칩 드라이버를 만들고, 그 라이브러리를 clockcfg에 넣어 칩 정의를 생성**합니다.

```
clock_simulator                               clockcfg
1 드라이버 → 2 테스트 → 3 라이브러리 ──복사──► 4 칩 정의 생성 → 5 프리셋 → 6 확인 → 7 커밋
```

두 저장소를 나란히 받아 두고([환경 구성](setup.md#칩-라이브러리를-직접-빌드할-때)), 아래의 `mychip`을 추가할 칩 이름(소문자)으로 바꿔 실행합니다.

> 라이브러리 없이 그림과 계산만 필요하면 YAML을 직접 쓸 수도 있습니다: [clock-model.md](../clock-model.md#칩-추가-방법)

## 1, 2. 드라이버 작성과 테스트

clock_simulator의 `document/new-chip.md`를 따릅니다. `make test TARGET=mychip`이 통과하면 다음으로 갑니다.

## 3. 라이브러리 빌드와 복사

`clock_simulator`에서 실행합니다. 쓸 OS와 CPU마다 하나씩 필요합니다.

**Windows** (PowerShell, x64와 ARM64)

```powershell
foreach ($arch in 'x64', 'arm64') {
    .\scripts\build-lib.ps1 -Toolchain clang-sdk -Arch $arch -Targets MYCHIP
    New-Item -ItemType Directory -Force ..\clockcfg\prebuilt\lib\win32-$arch | Out-Null
    Copy-Item build\lib\dist\lib\*.dll ..\clockcfg\prebuilt\lib\win32-$arch\
}
```

`build\lib\dist`는 실행할 때마다 비워지므로, 다음 CPU를 빌드하기 전에 복사합니다.

**Linux** (이 PC용)

```sh
scripts/build-lib.sh --targets MYCHIP
dir=../clockcfg/prebuilt/lib/$(node -p 'process.platform + "-" + process.arch')
mkdir -p "$dir" && cp build/lib/dist/lib/*.so "$dir"/
```

## 4. 칩 정의 생성

여기부터는 `clockcfg`에서 실행합니다.

```sh
npm run chipgen -- mychip
```

`chips/mychip/`에 `chip.yaml`, 시트별 YAML, `layout.xml`이 생깁니다. **직접 고치지 말고**, 라이브러리나 프리셋이 바뀌면 다시 생성합니다.

## 5. 프리셋

앱을 처음 열었을 때의 설정입니다. **없으면 PLL이 모두 꺼진 상태가 기본값이 되고 `npm test`의 일부가 실패**합니다.

`chips/defaults/mychip/example/preset.yaml`

```yaml
name: example
title: Example
all_plls_on: false
all_gates_on: false
```

`chips/defaults/mychip/example/clocks.json`

```json
{
    "version": 1,
    "clocks": [
        { "node": "hse", "rate": 40000000, "enable": true },
        { "node": "pll1_ref", "mux": 1 },
        { "node": "pll2_ref", "mux": 1 },
        { "node": "pll1", "pll": { "refdiv": 1, "fbdiv": 30 }, "enable": true },
        { "node": "ker_uart1", "mux": 0, "div": 12, "enable": true }
    ]
}
```

| 키 | 값 |
|---|---|
| `node` | 라이브러리의 노드 이름 |
| `rate` | 주파수, Hz 숫자 |
| `mux` | 입력의 번호 (0부터) |
| `div` | 분주비 |
| `pll` | PLL 매개변수. 이름은 `ckc_tool_pll.c`의 필드 이름 |
| `enable` | `true` / `false` |

반드시 지킬 것:

- **적은 순서대로 적용**됩니다. 발진기 → PLL 기준 클럭 → PLL → 나머지 순서로 적습니다.
- PLL 기준 클럭은 **쓰지 않는 PLL의 것까지** 켜져 있는 발진기로 맞춥니다.
- PLL을 하나 이상 켜고, 그 PLL을 쓰는 클럭도 하나 이상 켭니다.
- 시뮬레이터의 `ckc-summary` 예제 JSON은 그대로 쓸 수 없습니다. `"40MHz"`는 `40000000`으로, `"parent": "hse"`는 `"mux": 번호`로 바꿉니다.

저장한 뒤 **다시 생성**합니다.

```sh
npm run chipgen -- mychip
```

## 6. 확인

```sh
npm test
npm run test:gui
npm start
```

테스트는 설치된 모든 칩을 자동으로 검사하므로 따로 추가할 것이 없습니다. 앱에서는 칩 목록에 나오는지, 기본 설정에 오류나 note가 없는지, 주요 클럭의 주파수가 데이터 시트와 맞는지 봅니다.

## 7. 커밋

칩 정의와 라이브러리는 실수로 올라가지 않게 `.gitignore`에 있어 `-f`가 필요합니다. **공개해도 되는 칩인지 먼저 확인합니다.**

```sh
git add -f chips/mychip chips/defaults/mychip prebuilt/lib/*/*mychip.*
git status
git commit -m "add mychip"
```

## 체크리스트

- [ ] clock_simulator: `make test TARGET=mychip`, `make misra` 통과
- [ ] 라이브러리: `prebuilt/lib/`에 배포할 OS와 CPU마다 하나씩
- [ ] `chips/defaults/mychip/` 프리셋을 만들고 `chipgen` 다시 실행
- [ ] `npm test`, `npm run test:gui` 통과
- [ ] README의 지원 칩과 CHANGELOG 갱신
- [ ] 두 저장소 모두 커밋

## 이미 있는 칩의 드라이버를 고쳤을 때

3 → 4 → 6 → 7만 합니다. 모든 OS와 CPU의 라이브러리를 함께 갱신합니다.
