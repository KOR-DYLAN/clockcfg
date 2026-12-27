# 칩셋 드라이버 (clk_sim)

칩셋별 동작(rate 계산, mux/div/PLL/gate 설정)은 **clk_sim 시뮬레이터 라이브러리**가 맡습니다. clockcfg는 이 라이브러리를 Node-API 애드온(`native/clk_sim_addon.c`, `dlopen`/`LoadLibrary`)으로 불러 쓰기만 하고, 칩 YAML은 구조(노드, 연결, 배치, 한계값)를 담당합니다. `driver`가 없는 칩 정의는 내장 평가기로 동작합니다.

헤더: [`prebuilt/include/clk_sim.h`](../prebuilt/include/clk_sim.h). 라이브러리와 헤더는 시뮬레이터 빌드 결과를 복사한 것이며, 이 저장소에서는 빌드하지 않습니다.

**헤더는 칩셋에 의존하지 않습니다.** 노드 종류나 PLL 형식의 목록이 없고, 노드를 어떻게 제어하는지는 라이브러리에 물어봅니다(아래 "노드의 제어 방법"). 칩셋이나 새 PLL이 추가되어도 라이브러리만 바뀌고 헤더, 애드온, 화면은 그대로입니다.

## 구성

- 파일 이름: `libclk_sim_<target>.so` / `.dylib`, Windows는 `clk_sim_<target>.dll` (`<target>`은 `chips/<칩>/chip.yaml`의 `driver` 값).
- 찾는 위치: `prebuilt/lib/<platform>-<arch>/` (Node의 `process.platform`-`process.arch`. 예: `linux-x64`, `linux-arm64`, `win32-x64`. 환경 변수 `CLOCKCFG_DRIVERS`로 변경).
- 라이브러리는 `clk_sim_<target>_get_api` 하나를 export하고, 나머지 함수는 모두 `clk_sim_api_t` 함수 표에 들어 있습니다.
- `abi_version`이 헤더의 `CLK_SIM_ABI_VERSION`과 다르면 거부합니다.
- 함수 표는 끝에만 늘어납니다. 애드온은 `struct_size`로 라이브러리에 있는 함수를 구분하고, 없는 함수는 `NOTSUP`으로 처리하므로 이전 라이브러리도 계속 쓸 수 있습니다.
- 라이브러리는 설정을 계속 기억하고, mux 변경 결과가 직전 주파수에 따라 달라집니다(현재 주파수를 유지하려다 분주 범위를 넘으면 `ERR`). 그래서 평가, rate 설정, 프리셋 적용은 매번 `reset()`에서 시작합니다. 라이브러리에 `reset` 함수가 있으면 그것이 칩의 power-on 상태로 되돌리고, 없는 이전 라이브러리는 `init()` 뒤에 모든 SFR을 0으로 씁니다. `init()`만으로는 레지스터가 초기화되지 않습니다. power-on 값이 0이 아니거나 set/clear 레지스터가 있는 칩은 `reset`이 있는 라이브러리가 필요합니다.
- mux가 분주기를 거친 클럭을 받을 때도 `get_parent`가 분주기 앞의 PLL을 돌려주는 라이브러리가 있어, 실제 입력은 주파수로 구분합니다(`ClkSimSession.getSource()`).
- 세션은 target별로 하나이며 앱이 끝날 때까지 유지합니다.
- 로드 실패(파일 없음, 애드온 미빌드, ABI 불일치 등)는 앱을 멈추지 않고 `driver_warning`으로 보고한 뒤 내장 평가기로 계산합니다.

## 사용하는 연산

노드는 이름으로 찾은 `uint32` id로 가리킵니다(`find_node`). 반환값은 `CLK_SIM_OK`(0) 또는 음수 상태 코드이고, `status_string`이 그 뜻을 짧은 영어 문장으로 돌려줍니다. 화면은 이 문장을 오류의 이유로 씁니다.

| 기능 | 함수 | 용도 |
|---|---|---|
| get-rate | `get_rate` | 모든 노드의 주파수 |
| set-rate | `set_rate` | 외부 클럭, PLL 출력, `POST rate`의 commit |
| determine-rate | `determine_rate` | 상태를 바꾸지 않고 도달 가능한 rate (`POST rate`, commit 없음) |
| enable | `set_enable`, `get_enable` | PLL 켜기/끄기, gate |
| mux | `set_parent`, `get_parent` | 입력 선택 |
| 초기화 | `reset`, `init` | 평가와 preset 적용의 시작 상태 |
| 레지스터 순서 | `dump_node_regs`, `format_reg_detail`, `get_mmio_path_info` | `POST sequence` |
| 메모리 이미지 | `get_sfr_block_info`, `get_sfr_size`, `get_sfr_base`, `read_sfr`, `write_sfr` | 덤프 읽기와 내보내기 (`GET memory-map`, `POST memory-export`, `POST memory-import`) |
| 매개변수 | `get_num_params`, `get_param_info`, `get_param_range`, `get_params`, `set_params` | PLL 비율과 확산 스펙트럼 표시, `POST pll`, 저장된 값 적용, preset |
| 확산 스펙트럼 | `get_spread`, `set_spread` | 변조 주파수(Hz)와 깊이(ppm)로 읽고 쓰기 |
| 계산식 | `get_rate_formula` | 상세 패널의 PLL 주파수 계산식 |
| 주파수 범위 | `get_rate_range` | PLL의 최소·최대 rate. 드라이버가 알려 주지 않으면 라이브러리가 `determine_rate`로 경계를 찾습니다 |
| 안정화 시간 | `get_settle_time` | 레지스터 순서의 대기 시간 |
| div | `div_set_value`, `div_get_value` | 분주기. 칩 YAML 값은 분주비(raw + 1)이고 라이브러리에는 raw를 씁니다 |

## 규칙

- **노드 id**는 라이브러리의 노드 이름과 같습니다. 칩 YAML 노드에 `hw`가 있으면 설정은 `hw` 노드에 씁니다(아래 제어가 여럿인 노드).
- 라이브러리는 프로세스당 클럭 트리 하나를 전역으로 가지며, 요청 사이에 설정이 남습니다. 그래서 요청마다 모든 설정을 다시 넣고, 이미 원하는 값인 설정은 쓰지 않습니다(동작하지 않는 입력을 가리키는 mux는 같은 입력을 다시 선택해도 거부됩니다).
- Electron main 스레드와 백엔드 worker가 같은 라이브러리를 공유하므로, 적용부터 읽기까지는 애드온의 프로세스 전역 lock(`ClkSimSession.exclusive`) 안에서 실행합니다.
- 노드 한계(min/max clock)는 `get_rate_range`가 알려 주는 값을 `GET chip`의 `limits`로 화면에 보냅니다. 알려 주지 않는 노드는 unknown으로 보입니다. 칩 정의에 `limit`이 있으면 그 값이 우선하고, clockcfg가 검사도 합니다.
- 라이브러리가 요청과 다른 값을 쓰면(반올림, 거부 등) 화면의 Summary 아래에 note로 보입니다. 예: `"the simulator uses "pll0_div" instead of "pll0""`.

## 노드의 제어 방법

`get_node_info`의 `caps`가 노드에 있는 제어를 알려 주고, chipgen은 이것만 보고 칩 YAML 노드를 정합니다.

| `caps` | 입력 | 칩 YAML 노드 | 값 |
|---|---|---|---|
| 없음 | 없음 | `source` | 고정 주파수 |
| `RATE` | 없음 | `source` + `range` | 주파수(Hz), `set_rate`로 넣음 |
| `ENABLE` | 없음 | `source`(`<이름>_src`) + `gate`(`<이름>`) | 끌 수 있는 발진기. 주파수는 source에, 켜기/끄기는 gate에 |
| `RATE` | 있음 | `pll` | 출력 주파수(Hz). 0이면 꺼짐(`ENABLE`이 없으면 항상 켜짐) |
| `PARENT` | 있음 | `mux` | 선택한 입력 노드 id |
| `DIV` | 있음 | `divider` | 분주비(raw + 1) |
| `ENABLE` | 있음 | `gate` | `true`/`false` |
| 없음 | 있음 | `out` | - |

이름이 없거나 예약된 노드는 칩 정의에 넣지 않습니다.

**매개변수**: 노드 고유의 설정(PLL의 분주비 등)은 라이브러리가 이름, 범위와 함께 알려 줍니다. `RATIO` 표시가 있으면 PLL 비율로, `SPREAD` 표시가 있으면 확산 스펙트럼(SSC) 설정으로 화면에 나옵니다. 하나씩 쓰면 잘못된 조합이 생길 수 있어 항상 전체를 한 번에 읽고 씁니다. clockcfg에는 매개변수 이름이 없습니다. 범위는 필드에 담을 수 있는 값이고, 조합이 가능한지는 `set_params`가 판단합니다.

**계산식**: 같은 필드를 가진 PLL도 식이 다를 수 있어(고정 배수, 필드 값 + 1 등) 라이브러리가 PLL마다 `fin * m / (p * 2^s)` 같은 문자열로 알려 줍니다. `fin`은 입력 주파수이고 나머지는 매개변수 이름입니다. 해석과 계산은 `src/shared/rate-formula.ts`가 합니다.

**저장된 PLL 설정**: 상태에 `<PLL id>:<매개변수>` 값이 있으면 `set_rate` 다음에 씁니다. 그 비율로 상태의 주파수가 나오지 않으면(나중에 주파수만 바꾼 경우) 주파수를 따르고, 비율은 라이브러리가 고르며 확산 스펙트럼 설정만 유지합니다.

**제어가 여럿인 노드**: 입력 선택, 분주기, enable을 함께 가지는 노드가 있고, `set_parent`가 그 분주기도 바꿀 수 있습니다. 칩 정의에서는 설정마다 노드 하나로 나누어(선택 → 분주 → gate) 한 세트로 씁니다. 셋 다 있으면 다음과 같습니다.

| 노드 | 종류 | `hw` | 주파수 |
|---|---|---|---|
| `<이름>_sel` | mux | `<이름>` | 선택한 입력의 주파수 |
| `<이름>_div` | divider (입력 `<이름>_sel`) | `<이름>` | 라이브러리의 `get_rate(<이름>)` |
| `<이름>` | gate (입력 `<이름>_div`) | - | `get_rate(<이름>)`, 꺼져 있으면 0 Hz |

- enable이 없고 분주기만 있으면 `<이름>_sel`과 `<이름>`(divider) 두 노드, 둘 다 없으면 `<이름>`(mux) 하나입니다.
- 다른 노드는 `<이름>`을 입력으로 쓰므로 세트의 출력은 항상 gate 뒤입니다. rate 요청은 `<이름>`에 해야 하고, `set_rate`는 clock을 켜지 않습니다.
- 라이브러리의 `get_rate`는 enable과 관계없이 주파수를 돌려줍니다. 화면은 내장 모델과 같게, 꺼진 gate와 그 뒤의 노드를 0 Hz로 보여 줍니다(기존 GATE 노드도 같음).
- 한 세트는 화면에서 얇은 상자로 묶여 붙어 그려지고, 시트를 나눌 때도 갈라지지 않습니다. Tree 창에서는 한 줄(`sel`, `div`, `enabled/disabled`)로 보입니다.

## 적용 순서

드라이버 코드는 네 파일입니다.

| 파일 | 내용 |
|---|---|
| `src/lib/driver.ts` | 앱이 요청하는 일: 평가, PLL 비율, 주파수 설정(Determine/Set) |
| `src/lib/driver-apply.ts` | 설정 → 라이브러리(`applyState`) |
| `src/lib/driver-read.ts` | 라이브러리 → 설정과 주파수(`readBack`, `readRates`, `readSettings`) |
| `src/lib/driver-session.ts` | 열린 라이브러리 하나. 노드 이름으로 호출(`DriverSession`) |

`evaluateWithDriver`는 상태를 라이브러리에 넣을 때 다음 순서로 호출합니다.

1. `range`가 있는 source(외부 클럭): `set_rate`. 이어서 켤 발진기를 켭니다. 끌 발진기는 다른 클럭이 쓰고 있을 수 있어 맨 마지막에 끕니다
2. PLL의 기준 클럭을 고르는 mux와 분주기, 그다음 PLL: `set_enable`(값 > 0), 켜는 경우 `set_rate`. 비율이 정해져야 켜지는 PLL은 `set_rate` 뒤에 다시 켭니다. enable 제어가 없는 PLL이 돌려주는 `NODE`/`NOTSUP`은 무시
3. 나머지 mux: `set_parent` (mux가 입력 노드의 분주기를 바꿀 수 있어 분주기보다 먼저)
4. 분주기: `div_set_value`
5. 거부된 mux가 있으면 한 번 더 `set_parent`, 이어서 분주기를 다시 적용
6. gate: `set_enable`

그 뒤 설정을 다시 읽어(`readBack`) 요청과 비교하고, 모든 노드에 `get_rate`를 부른 뒤 같은 결과 조립 코드(`evaluateFromRates`)를 통과시킵니다. 따라서 오류, 레지스터 표시는 내장 평가기 모드와 동일합니다.

**오류는 원인만**: 설정 하나가 거부되면 그 뒤의 클럭도 모두 실패합니다. 이런 결과 오류(`get_rate` 실패, 돌지 않는 입력의 `set_parent` 거부)는 앞쪽 노드에 원인 오류가 있으면 빼고 원인만 남깁니다(`causes`). 거부된 주파수는 `get_rate_range`의 범위와 함께 설명하고, 범위를 모르면 `status_string`을 이유로 씁니다(`src/lib/problems.ts`).

## 메모리 이미지

`src/lib/memory-image.ts`가 설정과 레지스터 값을 서로 바꿉니다.

- **내보내기**: 설정을 적용한 뒤 블록을 읽습니다. 클럭 설정이 들어 있는 레지스터(값이 0이어도)와 0이 아닌 워드만 돌려줍니다.
- **읽기**: 현재 설정을 적용하고, 받은 워드를 그 위에 쓴 뒤 설정을 되읽습니다(`readSettings`). 받지 않은 레지스터의 설정은 그대로입니다. 외부 클럭의 주파수처럼 레지스터에 없는 설정도 그대로입니다.
- **확인**: 되읽은 설정을 다시 적용해 모든 클럭의 주파수를 덤프의 레지스터로 계산한 것과 비교하고, 다르면 `notes`로 알립니다. 라이브러리가 설정할 수 없는 조합이 덤프에 있는 경우입니다.
- **한 번에 클럭 하나만 보여 주는 레지스터**: 인덱스를 써서 고른 클럭의 설정만 읽히는 레지스터가 있는 칩은 덤프에 모든 설정이 들어가지 않습니다. 이런 레지스터는 읽을 때 건너뛰고, 내보내기와 읽기 모두 `Not complete` note로 알립니다(`DriverSession.indexedRegisters()`).
- 쓴 값을 그대로 갖지 않은 레지스터(상태, set/clear 등)도 읽을 때 note로 알립니다.
- 입력이 주파수로만 구분되는 mux가 있어, 되읽는 동안 시뮬레이터의 PLL을 모두 켜고 바로 뒤의 분주비를 2로 둡니다.

## 칩 정의 생성 (chipgen)

`chips/<target>/`은 라이브러리에서 생성합니다. 직접 고치지 말고 다시 생성합니다.

```
npm run chipgen                             # 라이브러리가 있는 모든 칩
npm run chipgen -- <target>                 # 하나만. prebuilt/lib/<platform>-<arch>에서 읽어 chips/에 씀
npm run chipgen -- <target> --lib-dir <dir> --out <dir>
```

- 노드, 연결, mux 입력, 분주기 범위(raw 값 탐색), PLL 최대 rate를 라이브러리에서 읽습니다.
- 기본값은 라이브러리의 reset 상태입니다. 설정할 수 없는 reset raw 값(예: 0)은 가장 가까운 허용 값으로 바꿉니다.
- 코드는 `src/tools/chipgen/`의 세 단계입니다: `read-tree.ts`(라이브러리 읽기), `sheets.ts`(시트와 묶음), `layout.ts`(배치). **칩셋 이름, 블록 이름, 클럭 이름을 조건으로 쓰지 않습니다.** 새 칩셋도 코드 수정 없이 같은 규칙을 거치고, `layout-smoke.test.ts`가 소스에 칩 이름이 없는지 검사합니다.
- 시트는 SFR block별로 나눕니다. 120개 노드보다 큰 block은 소스·PLL, 클럭 계열별, gate 시트로 나눕니다. 계열은 이름의 단어에서 찾습니다: 공통 앞부분을 뺀 첫 단어가 같으면(숫자는 무시) 한 계열입니다. 이어진 클럭(mux → 분주기 → gate)은 갈라지지 않습니다.
- 시트 안에서는 소스, PLL, 소스 분주기, 클럭 계열, gate(입력 클럭별) 띠로 나누고, 띠 안에서는 같은 폭의 열에 맞춰 놓습니다. 띠는 시트 파일의 `groups`로 쓰입니다.
- PLL의 분주기는 PLL 아래에 들여 놓습니다. 분주기에 자기 gate가 있으면 gate를 오른쪽에 놓고 선으로 잇습니다.
- preset의 항목은 파일에 적힌 순서대로 적용합니다. PLL의 기준 클럭을 PLL보다 먼저 적어야 합니다.
- `port: true`가 되는 클럭: PLL, PLL이나 소스를 바로 나누는 분주기(자기 gate가 있는 PLL 분주기는 제외), 발진기의 gate, 사용하는 곳이 4개보다 많은 클럭(같은 block의 gate만 12개 이하로 쓰면 제외), 선이 다른 노드를 지나가게 되는 클럭.
- 레지스터와 노드 한계(`limit`)는 생성하지 않습니다.
- `chips/defaults/<target>/<preset>/`이 있으면 `preset.yaml`과 그 안의 `*.json`(클럭별 설정)을 합쳐 라이브러리에 적용한 뒤 각 노드의 `default`에 씁니다. `preset.yaml`의 `summary_log`에 Linux `clk_summary` 출력 파일을 적으면 그 값도 씁니다. 기본 preset은 `default: true`가 있는 것이고, 없으면 이름순 첫 번째입니다.

## 새 칩셋 추가하기

1. 시뮬레이터에서 빌드한 `libclk_sim_<target>.so`를 `prebuilt/lib/<platform>-<arch>/`에 넣습니다(아래 참고). 헤더는 칩셋이 늘어도 바뀌지 않습니다.
2. `npm run chipgen -- <target>`으로 `chips/<target>/`을 생성합니다. 코드 수정은 필요 없습니다.
3. `npm test`를 실행합니다. `driver.test.ts`와 `register-sequence.test.ts`는 설치된 모든 라이브러리에 대해 기본 상태에 오류와 note가 없는지 등을 확인합니다.

`.gitignore`는 칩 정의와 preset(`chips/`), 라이브러리(`prebuilt/lib/`)를 제외합니다. 특정 칩에만 맞는 테스트는 `src/test/<이름>.local.test.ts`에 두면 `npm test`로 실행되지만 커밋되지 않습니다.

## 라이브러리 빌드와 교체

라이브러리는 빌드한 머신의 플랫폼에서만 열립니다. 쓰려는 플랫폼에서 빌드해 해당 폴더에 복사합니다. 아래의 `SIM_DIST`는 시뮬레이터 빌드 결과 디렉터리입니다.

```
dir=prebuilt/lib/$(node -p 'process.platform + "-" + process.arch')
mkdir -p "$dir" && cp "$SIM_DIST"/lib/* "$dir"/
```

Windows용 DLL은 Linux에서 MinGW로 만들 수 있습니다. 시뮬레이터 저장소에서 `library/build.sh --windows`를 실행하면 `library/build/windows/dist/lib/`에 생깁니다.

```
mkdir -p prebuilt/lib/win32-x64 && cp "$SIM_DIST"/lib/*.dll prebuilt/lib/win32-x64/
```

ARM64 Windows용 DLL은 `prebuilt/lib/win32-arm64/`에 넣습니다. x64와 ARM64 DLL은 서로 바꿔 쓸 수 없습니다.

## 앱 동작

- `evaluate`, `solve`: 드라이버가 있으면 그것으로 계산·검증(`engine:"driver"`), 없거나 로드에 실패하면 내장 평가기(`engine:"model"`, `driver_warning`에 이유).
- `POST rate`: 노드 하나의 rate를 determine/set. 드라이버가 없으면 솔버를 목표 1개로 사용.

## 알려진 한계

- 꺼진 PLL이 입력을 그대로 내보내는(bypass) 칩도 있지만, 내장 평가기는 꺼진 PLL을 0 Hz로 계산합니다. 드라이버를 쓰는 평가에는 영향이 없습니다.
- 외부 클럭의 입력 범위 `[0, 2 GHz]`는 라이브러리에서 읽은 값이 아니라 정한 값입니다.

## 레지스터 설정 순서

쓰기 목록과 순서는 라이브러리의 `dump_node_regs`가 정합니다. clockcfg는 실제 보드용 스크립트에 필요한 것만 더합니다(`src/lib/register-sequence.ts`). 칩셋별 표는 없습니다.

- **대기 시간**: 라이브러리의 `get_settle_time`이 노드별로 알려 줍니다(PLL은 lock 시간). 라이브러리가 알려 주지 않으면 1 ms를 씁니다. ms 단위 도구에서는 PLL 대기를 1 ms 단위로 올리고 1 us는 생략합니다.
- **공유 레지스터**: 여러 클럭의 설정이 같이 있는 레지스터(예: gate mask)는 자기 비트만 바꾸는 read-modify-write로 출력합니다. 비트는 시뮬레이터에서 그 설정만 바꿔 보고 달라진 곳으로 찾습니다. 쓸 때마다 필요하지만 읽히지 않는 비트(key, 명령)도 mask에 넣습니다.
- **인덱스 레지스터**: 값이 어느 클럭의 설정인지도 정하므로 mask 없이 전체를 씁니다.
- **한계**: 드라이버는 lock 비트와 busy 비트를 읽어 확인하지만 출력된 순서는 시간만 기다립니다. 공유하지 않는 레지스터는 32비트 전체를 쓰는데, 시뮬레이터의 레지스터는 0에서 시작하므로 드라이버가 다루지 않는 비트는 0이 됩니다(칩의 reset 값과 다를 수 있음).
- **설정 전체의 변경**(`changeSequence`): 두 설정의 레지스터를 시뮬레이터에서 각각 만들어 다른 클럭만 고릅니다. 라이브러리의 목록은 꺼진 클럭도 켜는 쓰기로 내놓으므로, 마지막 값은 목표 설정의 실제 레지스터에서 읽습니다. 만든 순서를 시작 설정의 레지스터에 재생해 목표와 다르면 `Not complete` note를 냅니다.
- **변경 순서**(`src/lib/change-order.ts`): 끄는 게이트 → 바뀔 PLL에서 떠나는 클럭 → PLL → 나머지 → 켜는 게이트를 기본으로 하되, 중간에 어떤 클럭도 전과 후보다 빨라지지 않고 양쪽에서 도는 클럭이 멈추지 않는 것을 먼저 고릅니다. 그래서 PLL이 빨라질 때는 분주를 먼저, 느려질 때는 나중에 바꿉니다. 피할 수 없으면 note로 알립니다. PLL은 바꾸는 동안 정상 주파수를 내지 않으므로 그때 물려 있는 클럭도 note로 알립니다.
- **변경의 한계**: 보드가 정확히 시작 설정에 있다고 가정합니다. 전압, 메모리 컨트롤러, 실행 중인 코드의 클럭처럼 클럭 레지스터 밖의 조건은 모릅니다.
- **검증**: `register-sequence.test.ts`가 출력된 순서를 초기화한 시뮬레이터에 그대로 써서 같은 주파수가 나오는지 확인합니다.
