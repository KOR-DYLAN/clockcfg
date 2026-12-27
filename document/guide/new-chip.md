# 새 Chipset 추가

clockcfg의 코드는 고치지 않는다. **clock_simulator에서 Chip Driver를 만들고, 그 Library를 clockcfg에 넣어 Chip 정의를 생성**한다.

```
clock_simulator                         clockcfg
1 Driver → 2 Test → 3 Library ──복사──► 4 Chip 정의 생성 → 5 Preset → 6 확인 → 7 Commit
```

두 Repository를 나란히 받아 두고([환경 구성](setup.md#chip-library를-직접-build할-때)), 아래의 `mychip`을 추가할 Chip 이름(소문자)으로 바꿔 실행한다.

> Library 없이 그림과 계산만 필요하면 YAML을 직접 쓸 수도 있다: [clock-model.md](../clock-model.md#chip-추가-방법)

## 1, 2. Driver 작성과 Test

clock_simulator의 `document/new-chip.md`를 따른다. `make test TARGET=mychip`이 통과하면 다음으로 간다.

## 3. Library Build와 복사

`clock_simulator`에서 실행한다. 쓸 OS와 CPU마다 하나씩 필요하다.

**Windows** (PowerShell, x64와 ARM64)

```powershell
foreach ($arch in 'x64', 'arm64') {
    .\scripts\build-lib.ps1 -Toolchain clang-sdk -Arch $arch -Targets MYCHIP
    New-Item -ItemType Directory -Force ..\clockcfg\prebuilt\lib\win32-$arch | Out-Null
    Copy-Item build\lib\dist\lib\*.dll ..\clockcfg\prebuilt\lib\win32-$arch\
}
```

`build\lib\dist`는 실행할 때마다 비워지므로, 다음 CPU를 Build하기 전에 복사한다.

**Linux** (이 PC용)

```sh
scripts/build-lib.sh --targets MYCHIP
dir=../clockcfg/prebuilt/lib/$(node -p 'process.platform + "-" + process.arch')
mkdir -p "$dir" && cp build/lib/dist/lib/*.so "$dir"/
```

## 4. Chip 정의 생성

여기부터는 `clockcfg`에서 실행한다.

```sh
npm run chipgen -- mychip
```

`chips/mychip/`에 `chip.yaml`, Sheet별 YAML, `layout.xml`이 생긴다. **직접 고치지 말고**, Library나 Preset이 바뀌면 다시 생성한다.

## 5. Preset

앱을 처음 열었을 때의 설정이다. **없으면 PLL이 모두 꺼진 상태가 기본값이 되고 `npm test`의 일부가 실패**한다.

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

| Key | 값 |
|---|---|
| `node` | Library의 Node 이름 |
| `rate` | 주파수, Hz 숫자 |
| `mux` | 입력의 번호 (0부터) |
| `div` | Divider Ratio |
| `pll` | PLL Parameter. 이름은 `ckc_tool_pll.c`의 Field 이름 |
| `enable` | `true` / `false` |

반드시 지킬 것:

- **적은 순서대로 적용**된다. Oscillator → PLL Reference Clock → PLL → 나머지 순서로 적는다.
- PLL Reference Clock은 **쓰지 않는 PLL의 것까지** 켜져 있는 Oscillator로 맞춘다.
- PLL을 하나 이상 켜고, 그 PLL을 쓰는 Clock도 하나 이상 켠다.
- Simulator의 `ckc-summary` 예제 JSON은 그대로 쓸 수 없다. `"40MHz"`는 `40000000`으로, `"parent": "hse"`는 `"mux": 번호`로 바꾼다.

저장한 뒤 **다시 생성**한다.

```sh
npm run chipgen -- mychip
```

## 6. 확인

```sh
npm test
npm run test:gui
npm start
```

Test는 설치된 모든 Chip을 자동으로 검사하므로 따로 추가할 것이 없다. 앱에서는 Chip 목록에 나오는지, 기본 설정에 오류나 note가 없는지, 주요 Clock의 주파수가 Datasheet와 맞는지 본다.

## 7. Commit

Chip 정의와 Library는 실수로 올라가지 않게 `.gitignore`에 있어 `-f`가 필요하다. **공개해도 되는 Chip인지 먼저 확인한다.**

```sh
git add -f chips/mychip chips/defaults/mychip prebuilt/lib/*/*mychip.*
git status
git commit -m "add mychip"
```

## Checklist

- [ ] clock_simulator: `make test TARGET=mychip`, `make misra` 통과
- [ ] Library: `prebuilt/lib/`에 배포할 OS와 CPU마다 하나씩
- [ ] `chips/defaults/mychip/` Preset을 만들고 `chipgen` 다시 실행
- [ ] `npm test`, `npm run test:gui` 통과
- [ ] README의 지원 Chip과 CHANGELOG 갱신
- [ ] 두 Repository 모두 Commit

## 이미 있는 Chip의 Driver를 고쳤을 때

3 → 4 → 6 → 7만 한다. 모든 OS와 CPU의 Library를 함께 갱신한다.
