# 상세 설계서

Layer와 부품의 큰 그림은 [아키텍처 설계서](software-architecture.md)에 있다. 여기서는 각 부품의 구조와 동작을 설명한다.

## 1. Module Layer Diagram

`src/lib/`의 실제 import에서 만든 그림이다. 빨간 선은 아래에서 위로 가는 유일한 예외다. 다른 경로로 이미 이어진 Dependency의 선은 생략했다. 예를 들어 `backend`는 `driver`도 직접 import하지만, `register-sequence`를 거쳐 이어지므로 그리지 않았다.

![Module Layer](svg/dd-layers.svg)

`paths`, `page-url`, `window-state`(L1)는 주로 L4가 쓰므로 뺐다.

## 2. Data Structure

### 2.1 Chip 정의

`chips/<chip>/`의 YAML과 XML을 합친 것이다. 파일 형식은 [clock-model.md](../clock-model.md)에 있다.

![Chip 정의](svg/dd-class-chip.svg)

- Node의 입력은 `in`(하나) 또는 `inputs`(mux)에 **Node id**로 적는다.
- `hw`는 Library의 Clock 이름이다. Clock 하나를 mux, Divider, gate로 나눠 그리면 셋이 같은 `hw`를 가진다.
- 설정은 `State = Record<Node id, number | string | boolean>`이다. mux는 입력의 id, gate는 `true`/`false`를 가진다.

### 2.2 결과

![결과 Type](svg/dd-class-result.svg)

## 3. Request 처리 (L3, L4)

![backend Class](svg/dd-class-backend.svg)

| 던진 오류 | Response |
|---|---|
| `HttpError(status)` | 그 Status Code |
| `BadRequest` | 400 |
| `ChipNotFound`, 모르는 route | 404 |
| 잘못된 Chip 정의, 그 밖의 Exception | 500 |

### 3.1 Chip 정의 읽기

![Chip Loader](svg/dd-act-loader.svg)

앱을 켜 둔 채로 Chip 파일을 고쳐도 다음 Request부터 반영된다.

### 3.2 Project 상태

![Project 상태](svg/dd-state-project.svg)

| 파일 | 내용 | Chip의 `state_version`보다 오래됐을 때 |
|---|---|---|
| `projects/<name>.json` | 저장한 설정 | 값을 유지하고 경고 |
| `projects/_autosave_<chip>.json` | 마지막 설정과 열려 있던 Project 이름 | Chip 기본값으로 시작 |
| `layouts/<chip>.layout.xml` | Node Layout | – |

### 3.3 창을 닫을 때

아직 저장되지 않은 Autosave는 Async Request로는 끝나기 전에 창이 닫힐 수 있어서, 이때만 Sync Request를 쓴다.

![닫기](svg/dd-seq-close.svg)

## 4. Driver Access (L1, L2)

![Driver Class](svg/dd-class-driver.svg)

| Class | 역할 |
|---|---|
| `ClkSimStore` | Library를 찾아 한 번만 Load. 실패하면 Exception 대신 이유를 돌려줌 |
| `ClkSimSession` | Function Table을 id 기준으로 감쌈 |
| `DriverSession` | 이름 기준 접근, 단위 변환(Divider Ratio = Register 값 + 1), 오류 문장 |

### 4.1 Engine 선택

![Engine 상태](svg/dd-state-engine.svg)

Request마다 다시 확인하므로, Library를 넣으면 다음 Request부터 쓴다.

### 4.2 Evaluate

![Evaluate Sequence](svg/dd-seq-evaluate.svg)

- `causes()`: 앞쪽 Node의 오류 때문에 생긴 오류를 뺀다. 사용자는 고칠 곳만 본다.
- `differences()`: Driver가 반올림하거나 거부해 달라진 값을 note로 만든다.

### 4.3 설정을 적용하는 순서

Driver는 꺼진 입력이나 범위 밖의 주파수를 거부한다. 그래서 신호가 흐르는 순서대로 적용하고, 거부된 mux는 Divider를 맞춘 뒤 한 번 더 시도한다.

![설정 적용](svg/dd-act-apply.svg)

### 4.4 Node 주파수 설정

`commit: false`는 미리 보기, `true`는 적용이다.

![주파수 설정](svg/dd-seq-rate.svg)

## 5. Solver (L2)

![Solver Class](svg/dd-class-solver.svg)

![Solver 흐름](svg/dd-act-solve.svg)

| 한도 | 값 |
|---|---|
| 목표 수 | 1~8 |
| 돌려주는 해 | 기본 5개, 최대 20개 |
| 허용 오차 | 기본 0.05 (5 %) |
| 탐색 단계 | 5,000,000. 넘으면 `truncated` |
| Node 하나의 값 | 100,000가지 |
| 시도하는 PLL 주파수 | 512개 |

탐색 방법의 자세한 설명은 [solver.md](../solver.md)에 있다.

## 6. Register 기능 (L2)

### 6.1 Clock 하나의 쓰기 순서

![쓰기 순서](svg/dd-seq-sequence.svg)

### 6.2 설정 변경 순서

![변경 순서](svg/dd-act-change.svg)

### 6.3 Register Dump 읽기

Dump에 없는 설정은 현재 값을 유지해야 하므로, Dump를 쓰기 전과 후를 비교해 달라진 것만 가져온다.

![Dump 읽기](svg/dd-seq-memory-import.svg)

| 기능 | 형식 |
|---|---|
| 쓰기 순서 | Text, C, U-Boot, TRACE32, devmem, OpenOCD |
| Register 값 내보내기 | 주소·값 쌍, Dump, Intel HEX, Binary |

## 7. 화면 (L5)

![Renderer Module](svg/dd-class-renderer.svg)

- 상태는 `store.app` 하나에 있고, 바꾸는 길은 `controller`뿐이다.
- 계산이 끝나면 `controller.paint()`가 모든 View를 다시 그린다. View끼리 서로 갱신하지 않는다.
- 그림에는 주요 Dependency만 있다. `controller`와 View는 서로 import한다(Circular Import). 함수 호출 시점에만 쓰므로 Load에는 문제가 없다.

### 7.1 값을 바꾸면

![편집 Sequence](svg/dd-seq-edit.svg)

| 시간 | 값 | 이유 |
|---|---|---|
| Evaluate Debounce | 60 ms | 입력하는 동안 Request를 줄임 |
| Autosave Debounce | 400 ms | Disk 쓰기를 줄임 |
| Undo 묶음 | 1초 | 같은 Node의 연속 변경을 한 단계로 |
| Undo 기록 | 200단계 | Memory 제한 |

## 8. Chip 정의 생성 (chipgen)

![chipgen](svg/dd-seq-chipgen.svg)

기존 `chips/<chip>/`은 지우고 새로 만든다. Preset은 `chips/defaults/`에 따로 있으므로 남는다.
