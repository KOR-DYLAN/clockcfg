# 목표 주파수 Solver

"SYSCLK을 100 MHz로" 같은 목표를 주면, 모든 Node가 한도 안에 있도록 mux와 Divider/Multiplier 값을 찾아 준다. 구현은 `src/lib/solver.ts`이고, 특정 Chip을 전혀 모르는 **범용 Graph 탐색**이다. Chip 정의(YAML)의 Node, 한도, 선택지와, Driver가 알려 주는 PLL의 범위만 쓴다.

## 입력과 결과

`solve(chip, request)`는 JSON을 받아 JSON을 돌려준다(`POST solve`가 그대로 부른다).

```jsonc
// request
{ "targets": [ { "node": "SYSCLK", "freq": 168000000 }, { "node": "PLLQ", "freq": 48000000 } ],
  "fixed":   ["PLLSRC"],            // 이 Node들은 state의 값을 유지
  "state":   { "HSE": 8000000, ... },// 현재 설정 (고정값과 선호값의 기준)
  "max_solutions": 5,                // 기본 5, 최대 20
  "max_error": 0.05 }                // 목표별 허용 상대 오차의 상한, 기본 5 %

// result
{ "solutions": [ { "state": {...전체 설정...}, "freq": {...Node별 주파수...},
                   "changes": [ { "id": "VCO", "from": 336, "to": 200 } ],
                   "affected": [],   // 목표와 그 경로 밖에서 rate가 바뀌는 Clock
                   "targets": [ { "node": "SYSCLK", "target": 1e8, "actual": 1e8, "error": 0 } ],
                   "error": 0 } ],
  "exact": true,        // 가장 좋은 해가 모든 목표와 정확히 일치 (상대 오차 1e-9 미만)
  "tolerance": 1e-9,    // 해를 찾은 오차 한도
  "truncated": false }  // 탐색 예산이 바닥남: 더 좋은 해가 있을 수 있음
```

잘못된 Request(없는 Node, 0 이하의 주파수, 중복 목표, 목표 0개 또는 9개 이상 등)은 `BadRequest`이고 API에서는 `400`이다.

## 무엇을 바꾸고 무엇을 바꾸지 않는가

- **바꾸는 것**: 선택지가 있는 Node 전부. mux, 그리고 `values` 또는 `range`가 있는 divider/multiplier이다. `fixed`에 적은 Node는 제외한다.
- **필요할 때만 바꾸는 것**: PLL Node(`pll`)의 주파수. PLL에는 다른 Clock도 달려 있으므로, PLL을 그대로 두고 정확히 맞출 수 있으면 건드리지 않는다. 꺼진 PLL을 켤 수도 있다. 범위를 모르거나 주파수를 설정할 수 없는 PLL은 바꾸지 않는다.
- **켜기만 하는 것**: 목표 경로에 있는 꺼진 gate.
- **바꾸지 않는 것**: Source(HSE, HSI 등). 기판에 달린 부품이라 사용자가 정한 값을 그대로 쓴다. Crystal이 25 MHz이면 `state`에 `HSE: 25000000`을 넣는다.
- 범위(`range`)로 정의된 Node는 정수 값을 모두 후보로 삼는다(후보가 10만 개를 넘는 Node는 조절 대상에서 제외).

## Algorithm

1. **Chip Compile**: Chip 정의를 Index 기반의 가벼운 구조로 바꾸고, Dependency(`in`, `inputs`, `factor_from`) 순서로 정렬한다(순환이면 오류). Evaluator와 같은 규칙으로 주파수를 계산한다.
2. **mux를 위에서 아래로 결정**: 목표 Node에서 거슬러 올라가며, 목표가 의존하는 mux만 하나씩 정해 가며 가지를 친다. 선택되지 않은 경로는 목표에 영향이 없으므로 탐색하지 않는다. 이렇게 하지 않으면 `SYSCLK = HSE`처럼 PLL을 쓰지 않는 해마다 무관한 PLL 값 수천 개가 중복 해로 나온다.
3. **Divider/Multiplier 값 탐색**: 정해진 경로의 조절 가능한 Node를 Dependency 순서로 전부 시도하되, Node 하나의 출력이 정해지는 즉시 **한도(`limit`)를 검사**하고, 목표 Node면 **목표와의 오차**를 검사해서 가지를 친다. PLL의 VCO 입력(1–2 MHz)이나 VCO 출력(100–432 MHz) 한도가 탐색 공간을 크게 줄인다.
4. **나머지 Node 채우기**: 목표와 상관없는 Node(APB Divider 등)도 한도는 지켜야 한다. **현재 값을 먼저 시도하고**, 안 되면 작은 값부터 시도해서 처음으로 모든 한도를 만족하는 값을 쓴다. 목표와 무관한 설정이 불필요하게 바뀌지 않는다.
5. **정렬**: 총 상대 오차 → 바뀌는 설정 개수 → 탐색 순서(결정적)의 순으로 후보를 고르고, 보여 줄 때는 오차가 같으면 함께 바뀌는 다른 Clock이 적은 해를 앞에 둔다. 그래서 현재 설정이 이미 맞으면 "변경 없음"이 1순위다.
6. **검증**: 후보마다 실제 `evaluate`를 다시 돌려서, 오류가 하나라도 있거나 실제 주파수가 허용 오차를 벗어나면 버린다. Solver가 Evaluator가 오류로 보는 설정을 제안하는 일은 없다.

### PLL까지 바꾸는 탐색

1. 먼저 PLL을 그대로 두고 찾는다. 정확한 해가 있으면 끝이다.
2. 없으면 PLL도 바꿔 가며 다시 찾는다. PLL이 낼 수 있는 모든 주파수가 아니라 **목표의 정수배**만, 현재 주파수에 가까운 것부터 시도한다(PLL당 최대 512개). Driver가 실제로 내는 주파수로 반올림한 값을 쓴다.
3. PLL을 바꾸는 해는 오차 → **함께 바뀌는 다른 Clock 수** → 바뀌는 설정 개수 순으로 정렬하고, 같은 경로에서는 하나만 보여 준다. PLL을 바꾸지 않는 가장 가까운 해(오차 5 % 이내)도 마지막에 함께 보여 준다.

Divider/Multiplier 값은 전부 시도하지 않는다. 목표에서 거꾸로 올라가며 각 Node에 허용되는 주파수 범위를 구해 두고, 그 안에 드는 값만 본다.

### 정확한 해가 없을 때

허용 오차를 `1e-9 → 1e-6 → 1e-4 → 1e-3 → 1e-2 → 5e-2 → … → max_error`로 단계적으로 넓히며 처음 해가 나오는 단계에서 멈춘다. 정확한 해가 있으면 `exact: true`이고, 없으면 그 단계에서 오차가 가장 작은 해들이 나온다. `max_error` 안에서도 없으면 `solutions`가 비어 있다(한도를 넘는 목표 등).

### 탐색 예산

오차 한도 한 단계마다 Node 방문 횟수에 상한(5백만)이 있다. 넘으면 그 단계를 멈추고 그때까지 찾은 해를 쓰며, 없으면 다음 단계로 넓힌다. 이때 `truncated: true`를 돌려준다. 이럴 때는 `fixed`로 설정을 일부 고정하면 탐색이 크게 줄어든다.

## 화면 (Solve Button)

Toolbar의 **Solve**가 Dialog를 연다.

- 목표 행: Clock 이름(입력하면 후보가 나옴)과 MHz 값. 경로에 PLL, mux, Divider가 있어 Solver가 바꿀 수 있는 Clock만 고를 수 있고(Source와 설정할 수 없는 PLL 제외), 처음에는 선택한 Node 또는 첫 후보의 현재 값이 들어 있다. **Add target**으로 목표를 더한다(예: SYSCLK 168 + PLLQ 48).
- **Keep these settings fixed**: 조절 가능한 Node를 Check해 고정한다. PLL도 고정할 수 있다.
- 결과는 최대 5개이고, "Exact" 또는 "Error 0.02 %"와 목표별 실제 값, 바뀌는 설정(`VCO 336 → 200`), 함께 바뀌는 다른 Clock이 보인다. 화면은 오차 50 %까지 가장 가까운 해를 찾는다. **Apply**를 누르면 그 설정이 Diagram에 적용되고, Project는 수정됨(●)으로 표시된다. 적용은 평소 편집과 같아서 Project 저장과 자동 저장에 그대로 반영된다.
- 해가 없으면 이유와 대처(목표 확인, 고정 해제)를 안내한다.

## 한계

- **USB 48 MHz는 자동으로 챙기지 않는다.** 목표로 준 Node만 맞춘다. SYSCLK만 요청하면 PLLQ는 "현재 값이 한도 안이면 유지"이므로 USB가 48 MHz가 아닐 수 있다. 필요하면 PLLQ를 목표에 추가한다.
- 목표가 많거나 선택지가 많은 Node가 얽히면 탐색량이 곱으로 늘어난다. Pruning이 잘 듣는 PLL 구조에서는 문제없지만, 한도가 없는 큰 범위의 Node가 여러 개 겹치면 예산에 닿을 수 있다.
- 소비 전력이나 Jitter 같은 비기능 기준은 없다. 오차와 변경 개수만 본다.
- flash wait state, Voltage Scale 같은 조건부 규칙은 Node 한도로 표현되지 않으므로 고려하지 않는다(결과 화면에 wait state는 그대로 계산됨).
- Chip 정의의 한도가 틀렸으면 Solver도 틀린 해를 낸다. 한도 값은 Datasheet와 대조되지 않았다.

## Driver와의 관계

`solve(chip, request, verify)`의 세 번째 Argument는 후보를 검증하는 Evaluate 함수다. Backend는 Driver가 있으면 Driver Evaluate를 넘겨, 화면에 보이는 rate와 같은 Engine으로 해를 확인한다. 네 번째 Argument(`PllRates`)는 PLL의 범위와 실제로 내는 주파수를 알려 준다. 없으면 Chip 정의의 `range`를 쓴다. Node의 **Set**(주파수 직접 설정)은 PLL과 gate를 고정하고 이 Solver를 쓴다(Driver가 없을 때).
