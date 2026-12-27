# Chipset Driver (clk_sim)

Chipset별 동작(rate 계산, mux/div/PLL/gate 설정)은 **clk_sim Simulator Library**가 맡는다. clockcfg는 이 Library를 Node-API Addon(`native/clk_sim_addon.c`, `dlopen`/`LoadLibrary`)으로 불러 쓰기만 하고, Chip YAML은 구조(Node, 연결, Layout, 한계값)를 담당한다. `driver`가 없는 Chip 정의는 Built-in Model로 동작한다.

Header: [`prebuilt/include/clk_sim.h`](../prebuilt/include/clk_sim.h). Library와 Header는 Simulator Build 결과를 복사한 것이며, 이 Repository에서는 Build하지 않는다.

**Header는 Chipset에 의존하지 않는다.** Node 종류나 PLL 형식의 목록이 없고, Node를 어떻게 제어하는지는 Library에 물어본다(아래 "Node의 제어 방법"). Chipset이나 새 PLL이 추가되어도 Library만 바뀌고 Header, Addon, 화면은 그대로다.

## 구성

- 파일 이름: `libclk_sim_<target>.so` / `.dylib`, Windows는 `clk_sim_<target>.dll` (`<target>`은 `chips/<chip>/chip.yaml`의 `driver` 값).
- 찾는 위치: `prebuilt/lib/<platform>-<arch>/` (Node의 `process.platform`-`process.arch`. 예: `linux-x64`, `linux-arm64`, `win32-x64`. 환경 변수 `CLOCKCFG_DRIVERS`로 변경).
- Library는 `clk_sim_<target>_get_api` 하나를 export하고, 나머지 함수는 모두 `clk_sim_api_t` Function Table에 들어 있다.
- `abi_version`이 Header의 `CLK_SIM_ABI_VERSION`과 다르면 거부한다.
- Function Table은 끝에만 늘어난다. Addon은 `struct_size`로 Library에 있는 함수를 구분하고, 없는 함수는 `NOTSUP`으로 처리하므로 이전 Library도 계속 쓸 수 있다.
- Library는 설정을 계속 기억하고, mux 변경 결과가 직전 주파수에 따라 달라진다(현재 주파수를 유지하려다 Divider 범위를 넘으면 `ERR`). 그래서 Evaluate, rate 설정, Preset 적용은 매번 `reset()`에서 시작한다. Library에 `reset` 함수가 있으면 그것이 Chip의 power-on 상태로 되돌리고, 없는 이전 Library는 `init()` 뒤에 모든 SFR을 0으로 쓴다. `init()`만으로는 Register가 초기화되지 않는다. power-on 값이 0이 아니거나 set/clear Register가 있는 Chip은 `reset`이 있는 Library가 필요하다.
- mux가 Divider를 거친 Clock을 받을 때도 `get_parent`가 Divider 앞의 PLL을 돌려주는 Library가 있어, 실제 입력은 주파수로 구분한다(`ClkSimSession.getSource()`).
- Session은 target별로 하나이며 앱이 끝날 때까지 유지한다.
- Load 실패(파일 없음, Build하지 않은 Addon, ABI 불일치 등)는 앱을 멈추지 않고 `driver_warning`으로 보고한 뒤 Built-in Model로 계산한다.

## 사용하는 연산

Node는 이름으로 찾은 `uint32` id로 가리킨다(`find_node`). 반환값은 `CLK_SIM_OK`(0) 또는 음수 상태 코드이고, `status_string`이 그 뜻을 짧은 영어 문장으로 돌려준다. 화면은 이 문장을 오류의 이유로 쓴다.

| 기능 | 함수 | 용도 |
|---|---|---|
| get-rate | `get_rate` | 모든 Node의 주파수 |
| set-rate | `set_rate` | External Clock, PLL 출력, `POST rate`의 commit |
| determine-rate | `determine_rate` | 상태를 바꾸지 않고 도달 가능한 rate (`POST rate`, commit 없음) |
| enable | `set_enable`, `get_enable` | PLL 켜기/끄기, gate |
| mux | `set_parent`, `get_parent` | 입력 선택 |
| 초기화 | `reset`, `init` | Evaluate와 preset 적용의 시작 상태 |
| Register 순서 | `dump_node_regs`, `format_reg_detail`, `get_mmio_path_info` | `POST sequence` |
| Memory Image | `get_sfr_block_info`, `get_sfr_size`, `get_sfr_base`, `read_sfr`, `write_sfr` | Dump 읽기와 내보내기 (`GET memory-map`, `POST memory-export`, `POST memory-import`) |
| Parameter | `get_num_params`, `get_param_info`, `get_param_range`, `get_params`, `set_params` | PLL Ratio와 Spread Spectrum 표시, `POST pll`, 저장된 값 적용, preset |
| Spread Spectrum | `get_spread`, `set_spread` | Modulation 주파수(Hz)와 Depth(ppm)로 읽고 쓰기 |
| Formula | `get_rate_formula` | Detail Panel의 PLL 주파수 Formula |
| 주파수 범위 | `get_rate_range` | PLL의 최소·최대 rate. Driver가 알려 주지 않으면 Library가 `determine_rate`로 경계를 찾는다 |
| 안정화 시간 | `get_settle_time` | Register 순서의 대기 시간 |
| div | `div_set_value`, `div_get_value` | Divider. Chip YAML 값은 Divider Ratio(raw + 1)이고 Library에는 raw를 쓴다 |

## 규칙

- **Node id**는 Library의 Node 이름과 같다. Chip YAML Node에 `hw`가 있으면 설정은 `hw` Node에 쓴다(아래 제어가 여럿인 Node).
- Library는 Process당 Clock Tree 하나를 Global로 가지며, Request 사이에 설정이 남는다. 그래서 Request마다 모든 설정을 다시 넣고, 이미 원하는 값인 설정은 쓰지 않는다(동작하지 않는 입력을 가리키는 mux는 같은 입력을 다시 선택해도 거부된다).
- Electron main Thread와 Backend worker가 같은 Library를 공유하므로, 적용부터 읽기까지는 Addon의 Process Global lock(`ClkSimSession.exclusive`) 안에서 실행한다.
- Node 한계(min/max clock)는 `get_rate_range`가 알려 주는 값을 `GET chip`의 `limits`로 화면에 보낸다. 알려 주지 않는 Node는 unknown으로 보인다. Chip 정의에 `limit`이 있으면 그 값이 우선하고, clockcfg가 검사도 한다.
- Library가 입력된 설정과 다른 값을 쓰면(반올림, 거부 등) 화면의 Summary 아래에 note로 보인다. 예: `"the simulator uses "pll0_div" instead of "pll0""`.

## Node의 제어 방법

`get_node_info`의 `caps`가 Node에 있는 제어를 알려 주고, chipgen은 이것만 보고 Chip YAML Node를 정한다.

| `caps` | 입력 | Chip YAML Node | 값 |
|---|---|---|---|
| 없음 | 없음 | `source` | 고정 주파수 |
| `RATE` | 없음 | `source` + `range` | 주파수(Hz), `set_rate`로 넣음 |
| `ENABLE` | 없음 | `source`(`<name>_src`) + `gate`(`<name>`) | 끌 수 있는 Oscillator. 주파수는 source에, 켜기/끄기는 gate에 |
| `RATE` | 있음 | `pll` | 출력 주파수(Hz). 0이면 꺼짐(`ENABLE`이 없으면 항상 켜짐) |
| `PARENT` | 있음 | `mux` | 선택한 입력 Node id |
| `DIV` | 있음 | `divider` | Divider Ratio(raw + 1) |
| `ENABLE` | 있음 | `gate` | `true`/`false` |
| 없음 | 있음 | `out` | - |

이름이 없거나 예약된 Node는 Chip 정의에 넣지 않는다.

**Parameter**: Node 고유의 설정(PLL의 Divider Ratio 등)은 Library가 이름, 범위와 함께 알려 준다. `RATIO` 표시가 있으면 PLL Ratio로, `SPREAD` 표시가 있으면 Spread Spectrum(SSC) 설정으로 화면에 나온다. 하나씩 쓰면 잘못된 조합이 생길 수 있어 항상 전체를 한 번에 읽고 쓴다. clockcfg에는 Parameter 이름이 없다. 범위는 Field에 담을 수 있는 값이고, 조합이 가능한지는 `set_params`가 판단한다.

**Formula**: 같은 Field를 가진 PLL도 식이 다를 수 있어(고정 배수, Field 값 + 1 등) Library가 PLL마다 `fin * m / (p * 2^s)` 같은 String으로 알려 준다. `fin`은 입력 주파수이고 나머지는 Parameter 이름이다. 해석과 계산은 `src/shared/rate-formula.ts`가 한다.

**저장된 PLL 설정**: 상태에 `<PLL id>:<param>` 값이 있으면 `set_rate` 다음에 쓴다. 그 Ratio로 상태의 주파수가 나오지 않으면(나중에 주파수만 바꾼 경우) 주파수를 따르고, Ratio는 Library가 고르며 Spread Spectrum 설정만 유지한다.

**제어가 여럿인 Node**: 입력 선택, Divider, enable을 함께 가지는 Node가 있고, `set_parent`가 그 Divider도 바꿀 수 있다. Chip 정의에서는 설정마다 Node 하나로 나누어(선택 → Divider → gate) 한 세트로 쓴다. 셋 다 있으면 다음과 같다.

| Node | 종류 | `hw` | 주파수 |
|---|---|---|---|
| `<name>_sel` | mux | `<name>` | 선택한 입력의 주파수 |
| `<name>_div` | divider (입력 `<name>_sel`) | `<name>` | Library의 `get_rate(<name>)` |
| `<name>` | gate (입력 `<name>_div`) | - | `get_rate(<name>)`, 꺼져 있으면 0 Hz |

- enable이 없고 Divider만 있으면 `<name>_sel`과 `<name>`(divider) 두 Node, 둘 다 없으면 `<name>`(mux) 하나다.
- 다른 Node는 `<name>`을 입력으로 쓰므로 세트의 출력은 항상 gate 뒤다. rate 설정은 `<name>`에 해야 하고, `set_rate`는 clock을 켜지 않는다.
- Library의 `get_rate`는 enable과 관계없이 주파수를 돌려준다. 화면은 Built-in Model과 같게, 꺼진 gate와 그 뒤의 Node를 0 Hz로 보여 준다(기존 GATE Node도 같음).
- 한 세트는 화면에서 얇은 상자로 묶여 붙어 그려지고, Sheet를 나눌 때도 갈라지지 않는다. Tree 창에서는 한 줄(`sel`, `div`, `enabled/disabled`)로 보인다.

## 적용 순서

Driver 코드는 네 파일이다.

| 파일 | 내용 |
|---|---|
| `src/lib/driver.ts` | 앱이 요청하는 일: Evaluate, PLL Ratio, 주파수 설정(Determine/Set) |
| `src/lib/driver-apply.ts` | 설정 → Library(`applyState`) |
| `src/lib/driver-read.ts` | Library → 설정과 주파수(`readBack`, `readRates`, `readSettings`) |
| `src/lib/driver-session.ts` | 열린 Library 하나. Node 이름으로 호출(`DriverSession`) |

`evaluateWithDriver`는 상태를 Library에 넣을 때 다음 순서로 호출한다.

1. `range`가 있는 source(External Clock): `set_rate`. 이어서 켤 Oscillator를 켠다. 끌 Oscillator는 다른 Clock이 쓰고 있을 수 있어 맨 마지막에 끈다
2. PLL의 Reference Clock을 고르는 mux와 Divider, 그다음 PLL: `set_enable`(값 > 0), 켜는 경우 `set_rate`. Ratio가 정해져야 켜지는 PLL은 `set_rate` 뒤에 다시 켠다. enable 제어가 없는 PLL이 돌려주는 `NODE`/`NOTSUP`은 무시
3. 나머지 mux: `set_parent` (mux가 입력 Node의 Divider를 바꿀 수 있어 Divider보다 먼저)
4. Divider: `div_set_value`
5. 거부된 mux가 있으면 한 번 더 `set_parent`, 이어서 Divider를 다시 적용
6. gate: `set_enable`

그 뒤 설정을 다시 읽어(`readBack`) 넣은 값과 비교하고, 모든 Node에 `get_rate`를 부른 뒤 같은 결과 조립 코드(`evaluateFromRates`)를 통과시킨다. 따라서 오류, Register 표시는 Built-in Model Mode와 동일하다.

**오류는 원인만**: 설정 하나가 거부되면 그 뒤의 Clock도 모두 실패한다. 이런 결과 오류(`get_rate` 실패, 돌지 않는 입력의 `set_parent` 거부)는 앞쪽 Node에 원인 오류가 있으면 빼고 원인만 남긴다(`causes`). 거부된 주파수는 `get_rate_range`의 범위와 함께 설명하고, 범위를 모르면 `status_string`을 이유로 쓴다(`src/lib/problems.ts`).

## Memory Image

`src/lib/memory-image.ts`가 설정과 Register 값을 서로 바꾼다.

- **내보내기**: 설정을 적용한 뒤 Block을 읽는다. Clock 설정이 들어 있는 Register(값이 0이어도)와 0이 아닌 Word만 돌려준다.
- **읽기**: 현재 설정을 적용하고, 받은 Word를 그 위에 쓴 뒤 설정을 되읽는다(`readSettings`). 받지 않은 Register의 설정은 그대로다. External Clock의 주파수처럼 Register에 없는 설정도 그대로다.
- **확인**: 되읽은 설정을 다시 적용해 모든 Clock의 주파수를 Dump의 Register로 계산한 것과 비교하고, 다르면 `notes`로 알린다. Library가 설정할 수 없는 조합이 Dump에 있는 경우다.
- **한 번에 Clock 하나만 보여 주는 Register**: Index를 써서 고른 Clock의 설정만 읽히는 Register가 있는 Chip은 Dump에 모든 설정이 들어가지 않는다. 이런 Register는 읽을 때 건너뛰고, 내보내기와 읽기 모두 `Not complete` note로 알린다(`DriverSession.indexedRegisters()`).
- 쓴 값을 그대로 갖지 않은 Register(상태, set/clear 등)도 읽을 때 note로 알린다.
- 입력이 주파수로만 구분되는 mux가 있어, 되읽는 동안 Simulator의 PLL을 모두 켜고 바로 뒤의 Divider Ratio를 2로 둔다.

## Chip 정의 생성 (chipgen)

`chips/<target>/`은 Library에서 생성한다. 직접 고치지 말고 다시 생성한다.

```
npm run chipgen                             # Library가 있는 모든 Chip
npm run chipgen -- <target>                 # 하나만. prebuilt/lib/<platform>-<arch>에서 읽어 chips/에 씀
npm run chipgen -- <target> --lib-dir <dir> --out <dir>
```

- Node, 연결, mux 입력, Divider 범위(raw 값 탐색), PLL 최대 rate를 Library에서 읽는다.
- 기본값은 Library의 reset 상태다. 설정할 수 없는 reset raw 값(예: 0)은 가장 가까운 허용 값으로 바꾼다.
- 코드는 `src/tools/chipgen/`의 세 단계다: `read-tree.ts`(Library 읽기), `sheets.ts`(Sheet와 묶음), `layout.ts`(Layout). **Chipset 이름, Block 이름, Clock 이름을 조건으로 쓰지 않는다.** 새 Chipset도 코드 수정 없이 같은 규칙을 거치고, `layout-smoke.test.ts`가 Source Code에 Chip 이름이 없는지 검사한다.
- Sheet는 SFR block별로 나눈다. 120개 Node보다 큰 block은 Source·PLL, Clock 계열별, gate Sheet로 나눈다. 계열은 이름의 단어에서 찾는다: 공통 앞부분을 뺀 첫 단어가 같으면(숫자는 무시) 한 계열이다. 이어진 Clock(mux → Divider → gate)은 갈라지지 않는다.
- Sheet 안에서는 Source, PLL, Source Divider, Clock 계열, gate(입력 Clock별) 띠로 나누고, 띠 안에서는 같은 폭의 열에 맞춰 놓는다. 띠는 Sheet 파일의 `groups`로 쓰인다.
- PLL의 Divider는 PLL 아래에 들여 놓는다. Divider에 자기 gate가 있으면 gate를 오른쪽에 놓고 선으로 잇는다.
- preset의 항목은 파일에 적힌 순서대로 적용한다. PLL의 Reference Clock을 PLL보다 먼저 적어야 한다.
- `port: true`가 되는 Clock: PLL, PLL이나 Source를 바로 나누는 Divider(자기 gate가 있는 PLL Divider는 제외), Oscillator의 gate, 사용하는 곳이 4개보다 많은 Clock(같은 block의 gate만 12개 이하로 쓰면 제외), 선이 다른 Node를 지나가게 되는 Clock.
- Register와 Node 한계(`limit`)는 생성하지 않는다.
- preset이 없으면 PLL이 꺼진 reset 상태가 기본값이 되어 `npm test`의 일부가 실패한다.
- `chips/defaults/<target>/<preset>/`이 있으면 `preset.yaml`과 그 안의 `*.json`(Clock별 설정)을 합쳐 Library에 적용한 뒤 각 Node의 `default`에 쓴다. `preset.yaml`의 `summary_log`에 Linux `clk_summary` 출력 파일을 적으면 그 값도 쓴다. 기본 preset은 `default: true`가 있는 것이고, 없으면 이름순 첫 번째다.

## 새 Chipset 추가, Library 교체

순서와 명령은 [새 Chipset 추가](guide/new-chip.md)에 있다. Header, Addon, 화면의 코드는 바뀌지 않는다.

## 앱 동작

- `evaluate`, `solve`: Driver가 있으면 그것으로 계산·검증(`engine:"driver"`), 없거나 Load에 실패하면 Built-in Model(`engine:"model"`, `driver_warning`에 이유).
- `POST rate`: Node 하나의 rate를 determine/set. Driver가 없으면 Solver를 목표 1개로 사용.

## 알려진 한계

- 꺼진 PLL이 입력을 그대로 내보내는(bypass) Chip도 있지만, Built-in Model은 꺼진 PLL을 0 Hz로 계산한다. Driver를 쓰는 Evaluate에는 영향이 없다.
- External Clock의 입력 범위 `[0, 2 GHz]`는 Library에서 읽은 값이 아니라 정한 값이다.

## Register 설정 순서

쓰기 목록과 순서는 Library의 `dump_node_regs`가 정한다. clockcfg는 실제 Board용 Script에 필요한 것만 더한다(`src/lib/register-sequence.ts`). Chipset별 표는 없다.

- **대기 시간**: Library의 `get_settle_time`이 Node별로 알려 준다(PLL은 lock 시간). Library가 알려 주지 않으면 1 ms를 쓴다. ms 단위 Tool에서는 PLL 대기를 1 ms 단위로 올리고 1 us는 생략한다.
- **공유 Register**: 여러 Clock의 설정이 같이 있는 Register(예: gate mask)는 자기 Bit만 바꾸는 read-modify-write로 출력한다. Bit는 Simulator에서 그 설정만 바꿔 보고 달라진 곳으로 찾는다. 쓸 때마다 필요하지만 읽히지 않는 Bit(key, 명령)도 mask에 넣는다.
- **Index Register**: 값이 어느 Clock의 설정인지도 정하므로 mask 없이 전체를 쓴다.
- **한계**: Driver는 lock Bit와 busy Bit를 읽어 확인하지만 출력된 순서는 시간만 기다린다. 공유하지 않는 Register는 32-bit 전체를 쓰는데, Simulator의 Register는 0에서 시작하므로 Driver가 다루지 않는 Bit는 0이 된다(Chip의 reset 값과 다를 수 있음).
- **설정 전체의 변경**(`changeSequence`): 두 설정의 Register를 Simulator에서 각각 만들어 다른 Clock만 고른다. Library의 목록은 꺼진 Clock도 켜는 쓰기로 내놓으므로, 마지막 값은 목표 설정의 실제 Register에서 읽는다. 만든 순서를 시작 설정의 Register에 Replay해 목표와 다르면 `Not complete` note를 낸다.
- **변경 순서**(`src/lib/change-order.ts`): 끄는 gate → 바뀔 PLL에서 떠나는 Clock → PLL → 나머지 → 켜는 gate를 기본으로 하되, 중간에 어떤 Clock도 전과 후보다 빨라지지 않고 양쪽에서 도는 Clock이 멈추지 않는 것을 먼저 고른다. 그래서 PLL이 빨라질 때는 Divider를 먼저, 느려질 때는 나중에 바꾼다. 피할 수 없으면 note로 알린다. PLL은 바꾸는 동안 정상 주파수를 내지 않으므로 그때 물려 있는 Clock도 note로 알린다.
- **변경의 한계**: Board가 정확히 시작 설정에 있다고 가정한다. 전압, Memory Controller, 실행 중인 코드의 Clock처럼 Clock Register 밖의 조건은 모른다.
- **검증**: `register-sequence.test.ts`가 출력된 순서를 초기화한 Simulator에 그대로 써서 같은 주파수가 나오는지 확인한다.
