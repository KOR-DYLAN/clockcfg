# 칩셋 드라이버 API

칩셋별 동작(rate 계산, mux/div/PLL/gate 설정)은 **공유 라이브러리**로 분리할 수 있습니다. clockcfg는 이 라이브러리를 Node-API 애드온(`native/clkdrv_addon.c`, `dlopen`/`LoadLibrary`)으로 불러 쓰기만 하고, 칩 YAML은 구조(노드, 연결, 배치, 한계값)만 담당합니다. 드라이버가 없는 칩은 내장 평가기로 동작합니다.

헤더: [`include/clkdrv/clkdrv.h`](../include/clkdrv/clkdrv.h) (C99, C++에서도 그대로 include 가능). 예제 구현: [`drivers/stm32f407/clkdrv_stm32f407.c`](../drivers/stm32f407/clkdrv_stm32f407.c).

## 구성

- 파일 이름: `clkdrv_<이름>.so` / `.dylib` / `.dll` (`<이름>`은 `chips/<칩>/chip.yaml`의 `"driver"` 값).
- 찾는 위치: `build/drivers/` (환경 변수 `CLOCKCFG_DRIVERS`로 변경). 빌드는 `npm run build:drivers`.
- 드라이버는 `const clkdrv_ops *clkdrv_get_ops(void)` 하나만 export합니다. 나머지는 모두 `clkdrv_ops` 함수 표에 들어 있습니다.
- `abi_version`이 헤더의 `CLKDRV_ABI_VERSION`과 다르면 거부합니다.

## 연산

| 요구 기능 | 함수 | 설명 |
|---|---|---|
| set-rate | `set_rate(ctx, id, hz)` | 가장 가까운 설정으로 맞춘다. 루트 오실레이터면 그 주파수 자체를 바꾼다 |
| get-rate | `get_rate(ctx, id, &hz)` | 현재 설정에서의 주파수 |
| determine-rate | `determine_rate(ctx, id, &req)` | 상태를 바꾸지 않고 도달 가능한 가장 가까운 rate를 `req->rate`에 돌려준다. `min_rate`/`max_rate`(0이면 제한 없음) 밖이면 `ERANGE` |
| gate enable / disable | `gate_enable`, `gate_disable` | 클럭 게이트 |
| set / get mux | `set_mux(ctx, id, parent)`, `get_mux(ctx, id, buf, size)` | 부모 노드 id 문자열 |
| set / get div | `set_div(ctx, id, div)`, `get_div` | PLL에 속하지 않은 분주기 |
| set / get pll | `set_pll(ctx, id, &cfg)`, `get_pll` | M, N, frac, 출력 분주기 묶음 |

구현하지 않는 연산은 NULL로 두면 `ENOTSUP`으로 취급됩니다. 반환값은 `CLKDRV_OK`(0) 또는 음수 `CLKDRV_E*`입니다. 선택 사항인 `last_error(ctx)`는 사람이 읽을 사유를 돌려주며 UI에 그대로 표시됩니다.

## 규칙

- **id**는 칩 YAML의 노드 id와 같습니다. PLL은 `plls` 항목의 id(예: `"PLL"`)로 가리킵니다.
- `set_*`는 **자기 인자만 검증**하고 어떤 순서로 불러도 됩니다. 노드 한계(min/max clock)는 clockcfg가 칩 정의에서 검사합니다.
- PLL 소속 노드(M, N, P, Q)는 `set_div`가 아니라 `set_pll`로만 바꿉니다.
- context는 `create`로 만들며 서로 독립입니다. clockcfg는 요청마다 새로 만듭니다(상태 없음).
- 드라이버가 요청과 다른 값을 쓰면(반올림 등) 화면의 Summary 아래에 note로 보입니다.

## 칩 YAML과의 연결

```yaml
# chip.yaml
driver: stm32f407

# 시트 파일: PLL 그룹 (set_pll/get_pll 한 번에 대응하는 노드 묶음)
plls:
    - id: PLL
      label: Main PLL
      m: PLLM
      n: VCO
      outputs: [PLLP, PLLQ]
```

`gate` 노드는 `true`/`false` 상태를 가지고, 꺼지면 0 Hz입니다.

## 적용 순서

`evaluateWithDriver`(`src/lib/driver.ts`)는 상태를 드라이버에 넣을 때 오실레이터 → PLL → mux → 분주기 → gate 순으로 호출하고, 모든 노드에 `get_rate`를 부른 뒤 같은 결과 조립 코드(`evaluateFromRates`)를 통과시킵니다. 따라서 오류, 레지스터, flash wait state 표시는 내장 평가기 모드와 동일합니다.

## 새 칩셋 드라이버 만들기

1. `drivers/stm32f407/`을 복사하고 노드 id와 모델을 칩에 맞게 바꿉니다.
2. `CMakeLists.txt`에 `add_clkdrv(<이름> drivers/<이름>/clkdrv_<이름>.c)`를 추가합니다.
3. `chip.yaml`에 `"driver": "<이름>"`을 적습니다.
4. `src/test/driver.test.ts`처럼 내장 평가기와 무작위 상태로 비교하면 모델 불일치를 쉽게 찾을 수 있습니다.

## 앱 동작

- `evaluate`, `solve`: 드라이버가 있으면 그것으로 계산·검증(`engine:"driver"`), 없거나 로드에 실패하면 내장 평가기(`engine:"model"`, `driver_warning`에 이유).
- `POST rate`: 노드 하나의 rate를 determine/set. 드라이버가 없으면 솔버를 목표 1개로 사용.
