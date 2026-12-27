# Backend API

화면은 `window.clk.request(method, route, body)`로 `src/lib/backend.ts`를 호출한다(Electron IPC). Response는 `{ status, body }`이고, 오류는 `body.error`와 4xx/5xx 상태다. Network Port는 열지 않는다.

`evaluate`의 Response에는 `engine`(`"driver"` 또는 `"model"`), Driver 사용 시 `driver`와 `notes`(Driver가 입력된 설정과 다른 값을 쓴 경우), Driver를 못 불렀을 때 `driver_warning`이 추가된다. `pll`에는 PLL id별로 내부 설정(`fields`: 이름, 종류, 값, 범위)과 Spread Spectrum 상태(`spread`)가 들어간다. 꺼진 PLL도 들어가며, 값이 모두 0일 수 있다. 자세한 내용은 [driver-api.md](driver-api.md)에 있다.

## Request

| method | route | 설명 |
|---|---|---|
| GET | `chips` | 사용 가능한 Chip 이름 목록 (`["my-chip"]`). `chips/` 아래 `chip.yaml`이 있는 Directory |
| GET | `chip/<name>` | 여러 파일을 합친 Chip 정의 + `default_state`. Library가 있으면 `limits`(`{node: {min?, max?}}` Hz, 없는 Node는 모름)도 있다. 없으면 `404`, 정의 파일이 잘못됐으면 `500`과 문제의 파일·Node |
| POST | `evaluate` | 상태를 Evaluate해 주파수·오류·Register 값을 반환 |
| POST | `decode` | Register 값을 Node 값 변경으로 변환 |
| POST | `solve` | 목표 주파수를 만족하는 설정을 탐색 |
| POST | `rate` | Node 하나의 rate를 determine(`commit:false`) 또는 set(`commit:true`). Request `{chip, node, rate(Hz), state?, commit?}`, Response `{engine, ok, rate, via?, runs?, changes?, affected?, errors?, state?, error?, suggest?}`. `via`는 Node가 입력을 통과만 시켜서 대신 설정한 상위 Clock, `runs`는 그 Clock이 실제로 도는지(gate가 꺼져 있으면 `false`), `changes`는 바뀌는 설정, `affected`는 함께 바뀌는 다른 Clock, `errors`는 새로 생기는 오류. `state`는 `commit:true`일 때만 있음. `suggest`(Hz)는 단위를 잘못 입력한 것으로 보일 때 추정한 값 |
| POST | `change-sequence` | 한 설정에서 다른 설정으로 가는 Register 쓰기 순서. Request `{chip, from, to, path?}`(`from`, `to`는 설정 전체), Response는 `RegisterSequence`(`clock`, `rate` 없음). 단계의 `change`는 그 Clock에서 바뀌는 설정 |
| POST | `sequence` | Node의 Clock을 설정하는 Register 쓰기 순서. Request `{chip, node, state?, path?}`(`path`는 Address Map 번호), Response는 `src/shared/types.ts`의 `RegisterSequence` |
| GET | `memory-map/<chip>` | Clock Register Block의 이름, 크기, Address Map별 시작 주소. Simulator가 없으면 `400` |
| POST | `memory-export` | 설정에 해당하는 Register 값. Request `{chip, state}`, Response `{map, registers, notes}` (`registers`는 Block별 `[offset, value]` 목록) |
| POST | `memory-import` | Register 값에 해당하는 설정. Request `{chip, state, words: [[address, value]...], path?}`, Response `{ok, path, used, ignored, state, changes, notes, error?}`. `path`(Address Map)가 없으면 주소가 가장 많이 맞는 것을 고른다 |
| POST | `pll` | PLL 내부 설정(`params`)이나 Spread Spectrum(`spread`: `freq` Hz, `depth` ppm)을 바꿨을 때의 주파수와 저장할 전체 설정. `src/shared/types.ts`의 `PllResult` 참고 |
| POST | `preset` | `chips/defaults/<driver>/<preset>/`를 Library에 적용한 UI 상태. Request `{chip, preset, state?}`, Response `{preset, state, changes}` (`changes`는 이전 `state` 대비) |
| GET | `projects` | 저장된 Project 목록 (`name`, `chip`, `modified`). 자동 저장 파일은 제외 |
| GET | `project/<name>` | Project를 열어 Chip 정의에 맞게 Normalize한 상태를 반환 |
| PUT | `project/<name>` | Project 저장 |
| DELETE | `project/<name>` | Project 삭제 |
| POST | `project-export` | 설정을 Project 파일의 글로 바꿈. Request `{chip, state}`, Response `{text}` |
| POST | `project-import` | Project 파일의 글을 읽음. Request `{text}`, Response는 `project/<name>`과 같고 이름은 비어 있음. 저장하지 않으며, 파일에 없는 설정도 `warnings`에 넣음 |
| GET | `autosave/<chip>` | 해당 Chip의 마지막 Session (없으면 `404`) |
| PUT | `autosave/<chip>` | 마지막 Session 저장 |
| GET | `layout/<name>` | 저장된 Node Layout. 없으면 `404` |
| PUT | `layout/<name>` | Node Layout 저장 |
| DELETE | `layout/<name>` | 저장된 Layout 삭제 (기본 Layout으로 복귀) |

### POST evaluate

Request:

```json
{ "chip": "my-chip", "state": { "PLLM": 8, "VCO": 336, "SYSCLK": "PLLP" } }
```

Response는 [clock-model.md](clock-model.md)의 "결과" 형식이다. 알 수 없는 Chip이거나 `state`가 객체가 아니면 `400`이다. `state`에 없는 Node는 기본값을 쓴다.

### POST decode

Register에 쓴 값을 Node 값으로 풀어 준다. 상태는 Backend에 저장하지 않으므로 Client가 결과를 자기 상태에 반영하고 다시 `evaluate`를 호출한다.

```json
{ "chip": "my-chip", "register": "RCC_CFGR", "value": 37890 }
```

```json
{ "changes": { "SYSCLK": "PLLP", "HCLK": 1, "PCLK1": 4, "PCLK2": 2 },
  "errors":  [ { "field": "SW", "msg": "reserved encoding 3" } ] }
```

`value`는 0 ~ 0xFFFFFFFF의 정수여야 하고, 알 수 없는 Chip이나 Register이면 `400`이다. `errors`에 있는 Field의 Node는 `changes`에 들어 있지 않다.

### POST solve

목표 주파수가 나오는 설정을 찾는다. 본문은 `chip`과 [solver.md](solver.md)의 Request Field(`targets`, `fixed`, `state`, `max_solutions`, `max_error`)이다.

```json
{ "chip": "my-chip", "targets": [ { "node": "SYSCLK", "freq": 100000000 } ], "max_solutions": 2 }
```

결과는 `solutions`(각각 `state`, `freq`, `changes`, `targets`, `error`), `exact`, `tolerance`, `truncated`이다. 해가 없으면 `solutions`가 빈 Array이고 오류가 아니다. 없는 Node, 0 이하의 주파수 등 잘못된 Request는 `400`이다. Backend는 상태를 저장하지 않으므로 해를 적용하는 것은 Client이고, 적용한 설정은 평소처럼 `evaluate`로 확인된다.

### Project와 자동 저장

Project는 한 Chip의 **설정값(Node 상태)** 이다. Node 위치(Layout)는 포함하지 않고 따로 저장한다.

```
PUT project/my-board
{ "chip": "my-chip", "state": { "PLLM": 4, "PLLSRC": "HSI" } }
→ { "ok": true, "warnings": [ { "id": "BOGUS", "msg": "unknown node, ignored" } ] }

GET project/my-board
→ { "name": "my-board", "chip": "my-chip", "state": { ...모든 Node... }, "warnings": [] }
```

- 파일은 `projects/<name>.json`이고 형식은 `{ "format": "clockcfg-project", "version": 1, "chip": ..., "state": {...} }`이다. Chip의 Node 이름이 들어 있으므로 Directory 전체를 git에서 제외한다. 다른 사람에게는 **Export file**로 만든 파일을 준다.
- 저장과 열기 모두 Core의 `normalize_state`를 거친다. 기본값에서 시작해 유효한 값만 덮어쓰고, 모르는 Node는 버리고, Type이 틀린 값(mux에 없는 선택, 숫자가 아닌 값)은 기본값으로 되돌리며 `warnings`에 알린다. 범위를 벗어난 값은 사용자가 직접 입력한 것과 같으므로 그대로 유지하고 Evaluate 단계에서 오류로 표시한다.
- Chip 정의가 바뀌어 Node가 늘거나 줄어도 오래된 Project가 열린다. 없는 Chip이면 `404`, Project 파일 형식이 아니면 `400`이다.
- Chip의 `state_version`보다 오래된 **Project**는 저장된 값을 유지하고 `warnings`로 알린다. 오래된 **자동 저장**은 Chip 기본값으로 바뀌고 Project와의 연결도 끊긴다(그대로 저장해 Project를 덮어쓰지 않도록).
- 이름은 `[A-Za-z0-9_-]` 64자 이하이고 `_`로 시작할 수 없다. `_`로 시작하는 이름은 자동 저장용으로 예약되어 있다.
- **자동 저장**은 `projects/_autosave_<chip>.json`에 같은 형식으로 쓰고, 현재 열려 있는 Project 이름(`project`)도 함께 기록한다. Project 목록에는 나타나지 않는다.

### PUT layout/\<name\>

```json
{ "HSI": { "x": 20, "y": 20 }, "HSE": { "x": 20, "y": 140, "port": false } }
```

모든 값은 숫자 `x`, `y`를 가진 객체여야 하고, 아니면 `400`이다. 파일은 XML로 `layouts/<name>.layout.xml`에 저장한다(형식은 [clock-model.md](clock-model.md)의 layout.xml). 임시 파일(`*.tmp`)에 쓴 뒤 이름을 바꾸므로, 쓰는 도중에 종료되어도 기존 파일이 깨지지 않는다.

GET은 XML이 없으면 이전 Version의 `<name>.layout.json`을 읽는다. XML이 깨져 있으면 `500`이고 화면은 기본 Layout을 보여 주며 사유를 알린다. DELETE는 둘 다 지운다.

## Chip 정의 오류

Chip 정의 파일이 잘못되면 Chip을 쓰는 모든 Request(`chip`, `evaluate`, `decode`, Project 저장·열기)가 `500`과 함께 어느 파일의 무엇이 문제인지 돌려준다.

```json
{ "error": "invalid chip description: my-chip/bus.yaml: node 'PCLK1': unknown or missing input 'in'" }
```

Chip 파일은 Request 때마다 수정 시각과 크기를 확인해서 바뀌었을 때만 다시 읽는다. 앱을 다시 시작하지 않아도 다음 Request부터 반영되고, 고치다 만 상태도 위 오류로 바로 보인다.

## 입력 검증

- Chip, Project, Layout 이름은 `[A-Za-z0-9_-]`, 64자 이하만 허용한다. Directory 밖의 파일에 접근할 수 없다.
- 화면에서 온 값은 `src/lib/backend.ts`에서 Type을 검사한다.
- IPC Request는 앱의 `index.html`에서 온 것만 처리한다.
