# Clock Model (core)

Chip의 Clock Tree는 코드가 아니라 **YAML Data**(`chips/<name>/`)로 정의한다. Loader(`src/lib/chip-loader.ts`)가 여러 파일을 합치고, Core(`src/lib/clock-model.ts`)는 합쳐진 Graph를 해석하는 범용 Evaluator다. Chip을 추가할 때 코드를 고치지 않는 것이 목표다.

## Chip 정의 파일

Chip(chipset) 하나가 `chips/` 아래 Directory 하나이고, **Subsystem(Sheet)마다 YAML 파일 하나**로 나눈다. 큰 AP를 한 파일에 쓰지 않아도 되고, Subsystem 단위로 편집·Review할 수 있다.

```
chips/my-chip/
├── chip.yaml     Chip 전체 정보와 Sheet 목록
├── pll.yaml      "Source & PLL" Sheet
└── bus.yaml      "System & Bus" Sheet
```

Directory 이름이 Chip 이름(영문자·숫자·`_`·`-`)이고 `chip.yaml`이 있어야 Chip으로 인식된다. Loader(`src/lib/chip-loader.ts`)가 파일들을 합쳐서 아래 하나의 문서로 만들기 때문에, Core와 API, Frontend는 Chip이 나뉘어 있다는 것을 모른다.

### chip.yaml

```yaml
chip: MyChip
title: 화면 제목
flash: # flash wait state 규칙
    node: HCLK
    step: 30000000
summary: [SYSCLK, HCLK] # 우측 Summary Panel에 보일 Node
sheets: # Sheet = 파일 하나
    - id: pll
      title: Source & PLL
      file: pll.yaml
    - id: bus
      title: System & Bus
      file: bus.yaml
```

`flash`와 `summary`는 Chip 전체에 걸치므로 어느 Sheet의 Node든 가리킬 수 있다. `chip.yaml`에는 이 키만 쓸 수 있다.

### Sheet 파일 (예: pll.yaml)

```yaml
nodes: [] # 이 Subsystem의 Clock Tree (필수)
registers: [] # 선택: Register와 Bit Field (아래 참고)
plls: [] # 선택: PLL Group (Diagram의 이름 붙은 상자)
groups: [] # 선택: Node Group (Diagram의 이름 붙은 상자, 아래 참고)
```

- Node에는 `sheet`를 쓰지 않는다. 파일이 속한 Sheet가 자동으로 붙는다(쓰면 오류).
- **다른 파일의 Node를 id로 자유롭게 참조**할 수 있다(`in`, `inputs`, `factor_from`, Register Field의 `node`). 예를 들어 `bus.yaml`의 `SYSCLK`은 `pll.yaml`의 `PLLP`를 입력으로 쓴다. 화면에서는 다른 Sheet의 입력이 참조 Label로 그려진다.
- Node id와 Register id는 Chip 전체에서 유일해야 한다.
- Register는 어느 Sheet 파일에 둬도 되고, 보통 Register가 속한 Subsystem의 파일에 둔다.

### 기본 Layout (layout.xml)

```xml
<?xml version="1.0" encoding="UTF-8"?>
<layout chip="my-chip" version="1">
    <sheet id="pll">
        <node id="HSE" x="20" y="170"/>
        <node id="VCO" x="690" y="100" port="true"/>
    </sheet>
</layout>
```

모든 Node의 좌표가 있어야 한다. 좌표는 Sheet마다 독립된 Canvas 기준이다. `<sheet>`는 읽기 좋게 묶는 용도이고 Node id는 Chip 전체에서 유일하다. `port`는 선택이다. 화면의 **Save layout**이 같은 형식으로 저장하므로, 저장한 파일을 복사해 기본 Layout으로 쓸 수 있다.

### Load 시 검증

잘못된 정의는 실행 중에 이상하게 동작하지 않고, Load할 때 **파일 이름이 붙은 메시지**로 거절된다.

- YAML 문법 오류와 중복된 키(줄·열 위치 포함), 따옴표 없는 `address`·`match`, 알 수 없는 키(오타 방지), 없는 파일, 안전하지 않은 파일 이름
- 중복된 Node·Register·Sheet id (어느 파일과 겹치는지 표시)
- 존재하지 않는 Node 참조, 알 수 없는 Node `type`, mux의 `default`가 `inputs`에 없는 경우
- Register Bit 범위와 Pattern 폭 불일치, Pattern에 `0`, `1`, `x` 이외의 문자
- `layout.xml`의 XML 문법 오류, 좌표가 없는 Node, Chip에 없는 Node의 좌표

### Node 공통 Field

| Field | 설명 |
|---|---|
| `id` | Node 식별자 (Graph 연결과 상태의 키) |
| `label` | 화면에 표시할 이름 |
| `type` | 아래 Node 종류 중 하나 |
| `limit` | 이 Node **출력 주파수**의 `min` / `max` (Hz). 벗어나면 오류이고, 화면의 Node Card와 Detail Panel에 표시됨. `source`에 `range`만 있으면 그 범위를 Clock 한도로 표시 |
| `range` | 사용자가 입력하는 **값**의 `[min, max]` |
| `values` | 사용자가 고를 수 있는 값의 목록 (이 목록에 없으면 오류) |
| `default` | 기본 값 (mux는 입력 id String, 나머지는 숫자) |
| `hw` | 선택: Chipset Driver에서 이 Node의 설정을 가진 Node 이름 (기본: `id`). Driver의 한 Node를 Chip 정의에서 여러 Node(selector, divider, gate)로 나눌 때 씀([driver-api.md](driver-api.md)). 같은 `hw`를 가진 Node와 id가 `hw`인 Node는 화면에서 한 세트로 묶이고 Tree 창에서 한 줄이 됨 |

### Node 종류

| type | 출력 주파수 | 추가 Field |
|---|---|---|
| `source` | `freq` (고정값 또는 사용자 입력) | `freq` |
| `mux` | 선택된 입력의 주파수 | `inputs`: 입력 Node id 목록, `default`: 선택 |
| `divider` | 입력 ÷ 값 | `in`, `default`, `range` 또는 `values` |
| `multiplier` | 입력 × 값 | `in`, `default`, `range` 또는 `values` |
| `pll` | 입력이 0보다 크면 값(출력 주파수, Hz), 아니면 0. 값 0은 꺼짐 | `in`, `default`, 선택: `range` |
| `gate` | 켜지면 입력과 동일, 꺼지면 0 (아래 참고) | `in`, `default` |
| `out` | 입력과 동일 | `in` |
| `mulcond` | 참조한 Divider 값이 1이 아니면 입력 × `factor`, 1이면 입력 그대로 | `in`, `factor_from`(참조 Node id), `factor`(기본 2) |

`mulcond`는 일부 MCU의 Timer Clock 규칙(APB Divider가 1이 아니면 Timer Clock이 ×2)을 표현하기 위한 Node다.

## Sheet

Sheet는 Chip 정의를 나누는 단위이자 화면의 Tab이다. Sheet가 하나뿐이면 Tab 막대는 보이지 않는다.

- Sheet는 **표시 단위일 뿐**이다. 계산은 항상 전체 Node를 대상으로 하므로, 서로 다른 Sheet의 Node끼리 자유롭게 연결할 수 있다.
- Loader가 각 Node에 `sheet`(파일이 속한 Sheet id)를 붙여서 Frontend에 넘긴다.
- 다른 Sheet의 Node에서 오는 입력은 Frontend가 참조로 그린다([frontend.md](frontend.md)).

## Register

`registers`는 Node 값을 Hardware Register의 Bit에 대응시킨다. 변환은 **양방향**이고 Core가 담당한다.

```yaml
registers:
    - id: RCC_CFGR
      name: RCC_CFGR (clock configuration)
      address: '0x40023808'
      reset: '0x00000000'
      fields:
          - name: SW
            bits: [1, 0]
            node: SYSCLK
            map:
                - match: '00'
                  value: HSI
                - match: '01'
                  value: HSE
          - name: PLLM # map 없음 = direct
            bits: [5, 0]
            node: PLLM
```

- `bits`는 `[high, low]`이다. `address`는 String, `reset`은 숫자나 `'0x...'` String이다.
- **따옴표 주의**: `match`와 `address`는 반드시 따옴표로 감싼다. 따옴표가 없으면 YAML이 `0111`은 111, `0x40023808`은 정수로 읽으며, Loader는 이를 오류로 거절한다.
- **direct** Field(`map` 없음): Bit 값이 곧 Node 값이다(예: PLLM, PLLN).
- **map** Field: `match`는 MSB부터 쓴 Bit Pattern이고 `x`는 don't care이다. Reference Manual의 표를 그대로 옮길 수 있다. Bit → 값은 위에서부터 처음 일치하는 항목, 값 → Bit는 `x`를 0으로 해서 만든다. Pattern 길이는 Bit 폭과 같아야 한다.
- 목록에 없는 Bit는 **reset 값을 유지**한다. 값이 Mapping에 없는 Node(예: `PLLP=3`)의 Field는 `ok: false`가 되고 해당 Bit도 reset 값으로 남는다.

`evaluate` 결과의 `registers`에는 Register마다 `value`(Node 값에서 계산한 32-bit 값)와 Field별 `raw`, `ok`, `kind`, 그리고 map이면 `options`(`raw`, `pattern`, `label`)와 현재 선택 `sel`이 들어 있다. UI가 Bit 배치를 몰라도 되도록 선택지까지 내려주는 것이다.

`decodeRegister(chip, id, value)`는 반대 방향이다. Register 값을 Field별로 풀어 `{ changes: {node: value}, errors: [...] }`를 돌려준다. 예약된 Encoding(예: `SW=11`)은 오류로 보고하고 그 Node는 바꾸지 않는다. direct Field는 범위를 여기서 검사하지 않고, Evaluate 단계의 `range`/`limit` 검사에 맡긴다(Node 입력창에 범위 밖 값을 넣는 것과 같은 경로).

## Evaluate Algorithm

`evaluate(chip, state)`는 다음 순서로 동작한다.

1. Node id → Node Pointer 표를 만든다.
2. 모든 Node를 순회하며 `eval_node`를 호출한다. 이 함수는 **Recursion + Memoization**으로, 입력 Node를 먼저 계산하고 결과를 `freq` 표에 저장한다. 방문 중인 Node를 다시 만나면 순환으로 보고 Exception(`cycle at node`)을 던진다.
3. Node 하나를 계산할 때마다 `limit`을 검사해 `max`/`min`을 벗어나면 오류를 추가한다 (Floating Point 오차 허용 1e-6 Hz).
4. 계산이 끝나면 사용자 상태의 숫자 값을 검사한다. `range` 밖이거나 `values`에 없는 값이면 오류를 추가한다.
5. `flash`가 정의되어 있으면 `floor((f − 1) / step)`으로 wait state 수를 계산한다. (예: 168 MHz, step 30 MHz → 5)
6. Node별 선택지(`choices`)를 함께 돌려준다.

### 상태(state)

`{ "<node id>": value }` 형태의 객체다.

- mux: 선택한 입력 id (String)
- divider / multiplier: 숫자
- source: 주파수(Hz)

상태에 없는 Node는 Chip 정의의 `default`(source는 `freq`)를 쓴다. `defaultState`가 기본 상태를 만들어 준다.

### 결과

```jsonc
{
  "freq":    { "SYSCLK": 168000000.0, ... },        // Node별 주파수 (Hz)
  "errors":  [ { "id": "VCO", "msg": "..." } ],     // 제약 위반 목록
  "choices": { "PLLP": [2,4,6,8], ... },             // Node별 선택지
  "flash_ws": 5,                                      // flash wait state (정의된 경우)
  "fatal":   "..."                                    // 순환 등 Evaluate 자체가 실패한 경우에만
}
```

`errors`는 사용자 입력 때문에 생기는 정상적인 결과이고, `fatal`은 Chip 정의가 잘못된 경우에만 나온다.

## 상태 Normalize

`normalizeState(chip, state)`는 외부에서 온 상태(저장된 Project 등)를 이 Chip에 안전하게 쓸 수 있게 만든다. 기본 상태에서 시작해 유효한 값만 덮어쓰고, 모르는 Node나 Type이 틀린 값은 버리면서 `warnings`를 만든다. 값의 범위는 검사하지 않는다. 범위를 벗어난 값도 사용자 입력이므로 `evaluate`가 오류로 보여 주는 것이 맞기 때문이다.

## Chip 추가 방법

YAML을 직접 쓰는 방법이다. clk_sim Library가 있는 Chip은 직접 쓰지 않고 생성한다: [새 Chipset 추가](guide/new-chip.md)

1. `chips/<name>/` Directory를 만든다. Directory 이름이 Chip 이름이고 영문자·숫자·`_`·`-`만 쓸 수 있다.
2. `chip.yaml`에 Chip 이름, `flash`, `summary`, 그리고 Sheet 목록(`id`, `title`, `file`)을 적는다. Sheet가 하나여도 목록은 필수다.
3. Subsystem마다 Sheet 파일을 만들고 `nodes`(필요하면 `registers`)를 채우고 `layout.xml`에 좌표를 넣는다. Source에서 출력 방향으로 `in` / `inputs`를 연결하고, 다른 Sheet의 Node는 id로 그대로 참조한다. Node Card 크기는 160×74이다.
4. 파일을 고치면 다음 Request부터 반영된다(새 Chip Directory는 앱을 다시 열면 목록에 나타난다). 정의에 문제가 있으면 어느 파일의 무엇이 틀렸는지 화면의 Status Bar에 나온다.

코드 수정은 필요 없다. Node 종류로 표현할 수 없는 규칙(예: Register Bit에 따라 구조가 바뀌는 경우)이 필요하면 `src/lib/clock-model.ts`의 `evalNode`에 종류를 추가해야 한다.

## Test

`src/test/core.test.ts`가 기본 설정(HSE 8 MHz → 168 MHz), VCO 범위 위반, APB1 한도 위반, Timer ×2 규칙, HSI 직결, 허용되지 않는 값(`PLLP=3`, `PLLM=0`)을 검증한다. Register는 기본 설정의 Register 값(`PLLCFGR=0x27405408`, `CFGR=0x9402`), Decode, 예약 Encoding, don't-care Pattern, Node → Register → Node 왕복, 알 수 없는 Register를 검증한다.

```
npm test
```

Loader는 `src/test/loader.test.ts`가 검증한다. 실제 F407이 두 Sheet로 합쳐지는지, Repository의 Chip 목록, Sheet 사이의 참조가 되는지, 위 검증 항목마다 일부러 깨뜨린 Chip에서 파일 이름이 들어간 메시지가 나오는지, Cache가 파일 변경 때 다시 읽는지를 본다.

## 알려진 한계

- F407의 한도 값은 Datasheet와 대조하지 않았다.
- flash wait state는 3.3 V 조건의 단순 규칙 하나만 지원한다 (전압 구간별 표가 아님).
- Chip 이름이 곧 Directory 이름이라 같은 Chip의 변형(Package·Speed Grade)을 한 Directory 안에서 나누는 방법은 아직 없다.
- Voltage Scale과 Overdrive 같은 종속 규칙은 아직 없다.
- Register는 PLL과 Bus Divider 설정(RCC_PLLCFGR, RCC_CFGR)의 일부 Field만 정의했다. HSE/PLL on/ready 같은 제어·상태 Bit와 Field 이름·Bit 위치는 Reference Manual과 대조하지 않았다.

## gate Node, `plls`, `driver`

- `gate`: 입력 `in` 하나를 가지며 상태는 `true`/`false`이다. 꺼지면 0 Hz이고 한계값 검사 대상에서 제외된다. Register Field에서는 map Encoding(`"0": false, "1": true`)을 쓴다. Solver는 gate를 바꾸지 않는다.
- `plls`(Sheet 파일): PLL 하나를 이루는 Node 묶음 `{id, label, m(divider), n(multiplier), outputs(divider 1~8개)}`. Diagram에서 이름 붙은 점선 상자로 묶인다. id는 Node id와 겹치면 안 된다.
- `groups`(Sheet 파일): 화면에서 하나의 상자로 묶을 Node 목록 `{id, label(선택), nodes}`. 동작에는 영향이 없다. `nodes`는 비어 있으면 안 되고 같은 Sheet 파일의 Node만 쓸 수 있으며, Group id는 Chip 전체에서 유일해야 한다. chipgen은 Sheet마다 Node 종류별 Group(Clock sources, PLLs, Dividers, Clock muxes 등)을 쓴다.
- `pll` Node: PLL 하나를 출력 주파수 하나로 나타낸다. Chipset Driver가 M/N 등 내부 값을 정하는 Chip(clk_sim Chip)에서 쓴다. Built-in Model과 Solver는 값을 그대로 출력으로 쓴다. PLL 내부 설정은 상태에 `<id>:<name>` 정수로 함께 저장되고, Built-in Model과 Solver는 쓰지 않는다.
- `driver`(`chip.yaml`): 사용할 Chipset Driver(clk_sim target) 이름. 자세한 내용은 [driver-api.md](driver-api.md).

clk_sim Library에서 생성한 Chip 정의(`npm run chipgen`, [driver-api.md](driver-api.md))는 직접 고치지 말고 다시 생성한다.

Node의 `"port": true|false`는 이 Clock을 쓰는 곳에 선 대신 Label을 그릴지 정한다(기본: source만 `true`).
