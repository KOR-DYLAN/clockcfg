# 클럭 모델 (core)

칩의 클럭 트리는 코드가 아니라 **YAML 데이터**(`chips/<name>/`)로 정의합니다. 로더(`src/lib/chip-loader.ts`)가 여러 파일을 합치고, 코어(`src/lib/clock-model.ts`)는 합쳐진 그래프를 해석하는 범용 평가기입니다. 칩을 추가할 때 코드를 고치지 않는 것이 목표입니다.

## 칩 정의 파일

칩(chipset) 하나가 `chips/` 아래 디렉터리 하나이고, **서브시스템(시트)마다 YAML 파일 하나**로 나눕니다. 큰 AP를 한 파일에 쓰지 않아도 되고, 서브시스템 단위로 편집·리뷰할 수 있습니다.

```
chips/my-chip/
├── chip.yaml     칩 전체 정보와 시트 목록
├── pll.yaml      "Source & PLL" 시트
└── bus.yaml      "System & Bus" 시트
```

디렉터리 이름이 칩 이름(영문자·숫자·`_`·`-`)이고 `chip.yaml`이 있어야 칩으로 인식됩니다. 로더(`src/lib/chip-loader.ts`)가 파일들을 합쳐서 아래 하나의 문서로 만들기 때문에, 평가 코어와 API, 프런트는 칩이 나뉘어 있다는 것을 모릅니다.

### chip.yaml

```yaml
chip: MyChip
title: 화면 제목
flash: # flash wait state 규칙
    node: HCLK
    step: 30000000
summary: [SYSCLK, HCLK] # 우측 요약 패널에 보일 노드
sheets: # 시트 = 파일 하나
    - id: pll
      title: Source & PLL
      file: pll.yaml
    - id: bus
      title: System & Bus
      file: bus.yaml
```

`flash`와 `summary`는 칩 전체에 걸치므로 어느 시트의 노드든 가리킬 수 있습니다. `chip.yaml`에는 이 키만 쓸 수 있습니다.

### 시트 파일 (예: pll.yaml)

```yaml
nodes: [] # 이 서브시스템의 클럭 트리 (필수)
registers: [] # 선택: 레지스터와 비트필드 (아래 참고)
plls: [] # 선택: PLL 그룹 (다이어그램의 이름 붙은 상자)
groups: [] # 선택: 노드 그룹 (다이어그램의 이름 붙은 상자, 아래 참고)
```

- 노드에는 `sheet`를 쓰지 않습니다. 파일이 속한 시트가 자동으로 붙습니다(쓰면 오류).
- **다른 파일의 노드를 id로 자유롭게 참조**할 수 있습니다(`in`, `inputs`, `factor_from`, 레지스터 필드의 `node`). 예를 들어 `bus.yaml`의 `SYSCLK`은 `pll.yaml`의 `PLLP`를 입력으로 씁니다. 화면에서는 다른 시트의 입력이 참조 알약으로 그려집니다.
- 노드 id와 레지스터 id는 칩 전체에서 유일해야 합니다.
- 레지스터는 어느 시트 파일에 둬도 되고, 보통 레지스터가 속한 서브시스템의 파일에 둡니다.

### 기본 배치 (layout.xml)

```xml
<?xml version="1.0" encoding="UTF-8"?>
<layout chip="my-chip" version="1">
    <sheet id="pll">
        <node id="HSE" x="20" y="170"/>
        <node id="VCO" x="690" y="100" port="true"/>
    </sheet>
</layout>
```

모든 노드의 좌표가 있어야 합니다. 좌표는 시트마다 독립된 캔버스 기준입니다. `<sheet>`는 읽기 좋게 묶는 용도이고 노드 id는 칩 전체에서 유일합니다. `port`는 선택입니다. 화면의 **Save layout**이 같은 형식으로 저장하므로, 저장한 파일을 복사해 기본 배치로 쓸 수 있습니다.

### 로드 시 검증

잘못된 정의는 실행 중에 이상하게 동작하지 않고, 로드할 때 **파일 이름이 붙은 메시지**로 거절됩니다.

- YAML 문법 오류와 중복된 키(줄·열 위치 포함), 따옴표 없는 `address`·`match`, 알 수 없는 키(오타 방지), 없는 파일, 안전하지 않은 파일 이름
- 중복된 노드·레지스터·시트 id (어느 파일과 겹치는지 표시)
- 존재하지 않는 노드 참조, 알 수 없는 노드 `type`, mux의 `default`가 `inputs`에 없는 경우
- 레지스터 비트 범위와 패턴 폭 불일치, 패턴에 `0`, `1`, `x` 이외의 문자
- `layout.xml`의 XML 문법 오류, 좌표가 없는 노드, 칩에 없는 노드의 좌표

### 노드 공통 필드

| 필드 | 설명 |
|---|---|
| `id` | 노드 식별자 (그래프 연결과 상태의 키) |
| `label` | 화면에 표시할 이름 |
| `type` | 아래 노드 종류 중 하나 |
| `limit` | 이 노드 **출력 주파수**의 `min` / `max` (Hz). 벗어나면 오류이고, 화면의 노드 카드와 상세 패널에 표시됨. `source`에 `range`만 있으면 그 범위를 클럭 한도로 표시 |
| `range` | 사용자가 입력하는 **값**의 `[min, max]` |
| `values` | 사용자가 고를 수 있는 값의 목록 (이 목록에 없으면 오류) |
| `default` | 기본 값 (mux는 입력 id 문자열, 나머지는 숫자) |
| `hw` | 선택: 칩셋 드라이버에서 이 노드의 설정을 가진 노드 이름 (기본: `id`). 드라이버의 한 노드를 칩 정의에서 여러 노드(selector, divider, gate)로 나눌 때 씀([driver-api.md](driver-api.md)). 같은 `hw`를 가진 노드와 id가 `hw`인 노드는 화면에서 한 세트로 묶이고 Tree 창에서 한 줄이 됨 |

### 노드 종류

| type | 출력 주파수 | 추가 필드 |
|---|---|---|
| `source` | `freq` (고정값 또는 사용자 입력) | `freq` |
| `mux` | 선택된 입력의 주파수 | `inputs`: 입력 노드 id 목록, `default`: 선택 |
| `divider` | 입력 ÷ 값 | `in`, `default`, `range` 또는 `values` |
| `multiplier` | 입력 × 값 | `in`, `default`, `range` 또는 `values` |
| `pll` | 입력이 0보다 크면 값(출력 주파수, Hz), 아니면 0. 값 0은 꺼짐 | `in`, `default`, 선택: `range` |
| `gate` | 켜지면 입력과 동일, 꺼지면 0 (아래 참고) | `in`, `default` |
| `out` | 입력과 동일 | `in` |
| `mulcond` | 참조한 분주 값이 1이 아니면 입력 × `factor`, 1이면 입력 그대로 | `in`, `factor_from`(참조 노드 id), `factor`(기본 2) |

`mulcond`는 일부 MCU의 타이머 클럭 규칙(APB 분주가 1이 아니면 타이머 클럭이 ×2)을 표현하기 위한 노드입니다.

## 시트

시트는 칩 정의를 나누는 단위이자 화면의 탭입니다. 시트가 하나뿐이면 탭 막대는 보이지 않습니다.

- 시트는 **표시 단위일 뿐**입니다. 계산은 항상 전체 노드를 대상으로 하므로, 서로 다른 시트의 노드끼리 자유롭게 연결할 수 있습니다.
- 로더가 각 노드에 `sheet`(파일이 속한 시트 id)를 붙여서 프런트에 넘깁니다.
- 다른 시트의 노드에서 오는 입력은 프런트가 참조로 그립니다([frontend.md](frontend.md)).

## 레지스터

`registers`는 노드 값을 하드웨어 레지스터의 비트에 대응시킵니다. 변환은 **양방향**이고 코어가 담당합니다.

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

- `bits`는 `[상위, 하위]`입니다. `address`는 문자열, `reset`은 숫자나 `'0x...'` 문자열입니다.
- **따옴표 주의**: `match`와 `address`는 반드시 따옴표로 감쌉니다. 따옴표가 없으면 YAML이 `0111`은 111, `0x40023808`은 정수로 읽으며, 로더는 이를 오류로 거절합니다.
- **direct** 필드(`map` 없음): 비트 값이 곧 노드 값입니다(예: PLLM, PLLN).
- **map** 필드: `match`는 MSB부터 쓴 비트 패턴이고 `x`는 don't care입니다. 레퍼런스 매뉴얼의 표를 그대로 옮길 수 있습니다. 비트 → 값은 위에서부터 처음 일치하는 항목, 값 → 비트는 `x`를 0으로 해서 만듭니다. 패턴 길이는 비트 폭과 같아야 합니다.
- 목록에 없는 비트는 **reset 값을 유지**합니다. 값이 매핑에 없는 노드(예: `PLLP=3`)의 필드는 `ok: false`가 되고 해당 비트도 reset 값으로 남습니다.

`evaluate` 결과의 `registers`에는 레지스터마다 `value`(노드 값에서 계산한 32비트 값)와 필드별 `raw`, `ok`, `kind`, 그리고 map이면 `options`(`raw`, `pattern`, `label`)와 현재 선택 `sel`이 들어 있습니다. UI가 비트 배치를 몰라도 되도록 선택지까지 내려주는 것입니다.

`decodeRegister(chip, id, value)`는 반대 방향입니다. 레지스터 값을 필드별로 풀어 `{ changes: {노드: 값}, errors: [...] }`를 돌려줍니다. 예약된 인코딩(예: `SW=11`)은 오류로 보고하고 그 노드는 바꾸지 않습니다. direct 필드는 범위를 여기서 검사하지 않고, 평가 단계의 `range`/`limit` 검사에 맡깁니다(노드 입력창에 범위 밖 값을 넣는 것과 같은 경로).

## 평가 알고리즘

`evaluate(chip, state)`는 다음 순서로 동작합니다.

1. 노드 id → 노드 포인터 표를 만듭니다.
2. 모든 노드를 순회하며 `eval_node`를 호출합니다. 이 함수는 **재귀 + 메모이제이션**으로, 입력 노드를 먼저 계산하고 결과를 `freq` 표에 저장합니다. 방문 중인 노드를 다시 만나면 순환으로 보고 예외(`cycle at node`)를 던집니다.
3. 노드 하나를 계산할 때마다 `limit`을 검사해 `max`/`min`을 벗어나면 오류를 추가합니다 (부동소수점 오차 허용 1e-6 Hz).
4. 계산이 끝나면 사용자 상태의 숫자 값을 검사합니다. `range` 밖이거나 `values`에 없는 값이면 오류를 추가합니다.
5. `flash`가 정의되어 있으면 `floor((f − 1) / step)`으로 wait state 수를 계산합니다. (예: 168 MHz, step 30 MHz → 5)
6. 노드별 선택지(`choices`)를 함께 돌려줍니다.

### 상태(state)

`{ "<node id>": 값 }` 형태의 객체입니다.

- mux: 선택한 입력 id (문자열)
- divider / multiplier: 숫자
- source: 주파수(Hz)

상태에 없는 노드는 칩 정의의 `default`(source는 `freq`)를 씁니다. `defaultState`가 기본 상태를 만들어 줍니다.

### 결과

```jsonc
{
  "freq":    { "SYSCLK": 168000000.0, ... },        // 노드별 주파수 (Hz)
  "errors":  [ { "id": "VCO", "msg": "..." } ],     // 제약 위반 목록
  "choices": { "PLLP": [2,4,6,8], ... },             // 노드별 선택지
  "flash_ws": 5,                                      // flash wait state (정의된 경우)
  "fatal":   "..."                                    // 순환 등 평가 자체가 실패한 경우에만
}
```

`errors`는 사용자 입력 때문에 생기는 정상적인 결과이고, `fatal`은 칩 정의가 잘못된 경우에만 나옵니다.

## 상태 정규화

`normalizeState(chip, state)`는 외부에서 온 상태(저장된 프로젝트 등)를 이 칩에 안전하게 쓸 수 있게 만듭니다. 기본 상태에서 시작해 유효한 값만 덮어쓰고, 모르는 노드나 타입이 틀린 값은 버리면서 `warnings`를 만듭니다. 값의 범위는 검사하지 않습니다. 범위를 벗어난 값도 사용자 입력이므로 `evaluate`가 오류로 보여 주는 것이 맞기 때문입니다.

## 칩 추가 방법

YAML을 직접 쓰는 방법입니다. clk_sim 라이브러리가 있는 칩은 직접 쓰지 않고 생성합니다: [새 칩셋 추가](guide/new-chip.md)

1. `chips/<name>/` 디렉터리를 만듭니다. 디렉터리 이름이 칩 이름이고 영문자·숫자·`_`·`-`만 쓸 수 있습니다.
2. `chip.yaml`에 칩 이름, `flash`, `summary`, 그리고 시트 목록(`id`, `title`, `file`)을 적습니다. 시트가 하나여도 목록은 필수입니다.
3. 서브시스템마다 시트 파일을 만들고 `nodes`(필요하면 `registers`)를 채우고 `layout.xml`에 좌표를 넣습니다. 소스에서 출력 방향으로 `in` / `inputs`를 연결하고, 다른 시트의 노드는 id로 그대로 참조합니다. 노드 카드 크기는 160×74입니다.
4. 파일을 고치면 다음 요청부터 반영됩니다(새 칩 디렉터리는 앱을 다시 열면 목록에 나타납니다). 정의에 문제가 있으면 어느 파일의 무엇이 틀렸는지 화면 상태 줄에 나옵니다.

코드 수정은 필요 없습니다. 노드 종류로 표현할 수 없는 규칙(예: 레지스터 비트에 따라 구조가 바뀌는 경우)이 필요하면 `src/lib/clock-model.ts`의 `evalNode`에 종류를 추가해야 합니다.

## 테스트

`src/test/core.test.ts`가 기본 설정(HSE 8 MHz → 168 MHz), VCO 범위 위반, APB1 한도 위반, 타이머 ×2 규칙, HSI 직결, 허용되지 않는 값(`PLLP=3`, `PLLM=0`)을 검증합니다. 레지스터는 기본 설정의 레지스터 값(`PLLCFGR=0x27405408`, `CFGR=0x9402`), 디코드, 예약 인코딩, don't-care 패턴, 노드 → 레지스터 → 노드 왕복, 알 수 없는 레지스터를 검증합니다.

```
npm test
```

로더는 `src/test/loader.test.ts`가 검증합니다. 실제 F407이 두 시트로 합쳐지는지, 저장소의 칩 목록, 시트 사이의 참조가 되는지, 위 검증 항목마다 일부러 깨뜨린 칩에서 파일 이름이 들어간 메시지가 나오는지, 캐시가 파일 변경 때 다시 읽는지를 봅니다.

## 알려진 한계

- F407의 한도 값은 데이터시트와 대조하지 않았습니다.
- flash wait state는 3.3 V 조건의 단순 규칙 하나만 지원합니다 (전압 구간별 표가 아님).
- 칩 이름이 곧 디렉터리 이름이라 같은 칩의 변형(패키지·스피드 그레이드)을 한 디렉터리 안에서 나누는 방법은 아직 없습니다.
- 전압 스케일과 오버드라이브 같은 종속 규칙은 아직 없습니다.
- 레지스터는 PLL과 버스 분주 설정(RCC_PLLCFGR, RCC_CFGR)의 일부 필드만 정의했습니다. HSE/PLL on/ready 같은 제어·상태 비트와 필드 이름·비트 위치는 레퍼런스 매뉴얼과 대조하지 않았습니다.

## gate 노드, `plls`, `driver`

- `gate`: 입력 `in` 하나를 가지며 상태는 `true`/`false`입니다. 꺼지면 0 Hz이고 한계값 검사 대상에서 제외됩니다. 레지스터 필드에서는 map 인코딩(`"0": false, "1": true`)을 씁니다. 솔버는 게이트를 바꾸지 않습니다.
- `plls`(시트 파일): PLL 하나를 이루는 노드 묶음 `{id, label, m(divider), n(multiplier), outputs(divider 1~8개)}`. 다이어그램에서 이름 붙은 점선 상자로 묶입니다. id는 노드 id와 겹치면 안 됩니다.
- `groups`(시트 파일): 화면에서 하나의 상자로 묶을 노드 목록 `{id, label(선택), nodes}`. 동작에는 영향이 없습니다. `nodes`는 비어 있으면 안 되고 같은 시트 파일의 노드만 쓸 수 있으며, 그룹 id는 칩 전체에서 유일해야 합니다. chipgen은 시트마다 노드 종류별 그룹(Clock sources, PLLs, Dividers, Clock muxes 등)을 씁니다.
- `pll` 노드: PLL 하나를 출력 주파수 하나로 나타냅니다. 칩셋 드라이버가 M/N 등 내부 값을 정하는 칩(clk_sim 칩)에서 씁니다. 내장 평가기와 솔버는 값을 그대로 출력으로 씁니다. PLL 내부 설정은 상태에 `<id>:<이름>` 정수로 함께 저장되고, 내장 평가기와 솔버는 쓰지 않습니다.
- `driver`(`chip.yaml`): 사용할 칩셋 드라이버(clk_sim target) 이름. 자세한 내용은 [driver-api.md](driver-api.md).

clk_sim 라이브러리에서 생성한 칩 정의(`npm run chipgen`, [driver-api.md](driver-api.md))는 직접 고치지 말고 다시 생성합니다.

노드의 `"port": true|false`는 이 클럭을 쓰는 곳에 선 대신 이름표를 그릴지 정합니다(기본: source만 `true`).
