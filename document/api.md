# 백엔드 API

화면은 `window.clk.request(method, route, body)`로 `src/lib/backend.ts`를 호출합니다(Electron IPC). 응답은 `{ status, body }`이고, 오류는 `body.error`와 4xx/5xx 상태입니다. 네트워크 포트는 열지 않습니다.

`evaluate`의 응답에는 `engine`(`"driver"` 또는 `"model"`), 드라이버 사용 시 `driver`와 `notes`(드라이버가 요청과 다른 값을 쓴 경우), 드라이버를 못 불렀을 때 `driver_warning`이 추가됩니다. `pll`에는 PLL id별로 내부 설정(`fields`: 이름, 종류, 값, 범위)과 확산 스펙트럼 상태(`spread`)가 들어갑니다. 꺼진 PLL도 들어가며, 값이 모두 0일 수 있습니다. 자세한 내용은 [driver-api.md](driver-api.md)를 보세요.

## 요청

| method | route | 설명 |
|---|---|---|
| GET | `chips` | 사용 가능한 칩 이름 목록 (`["my-chip"]`). `chips/` 아래 `chip.yaml`이 있는 디렉터리 |
| GET | `chip/<name>` | 여러 파일을 합친 칩 정의 + `default_state`. 라이브러리가 있으면 `limits`(`{노드: {min?, max?}}` Hz, 없는 노드는 모름)도 있습니다. 없으면 `404`, 정의 파일이 잘못됐으면 `500`과 문제의 파일·노드 |
| POST | `evaluate` | 상태를 평가해 주파수·오류·레지스터 값을 반환 |
| POST | `decode` | 레지스터 값을 노드 값 변경으로 변환 |
| POST | `solve` | 목표 주파수를 만족하는 설정을 탐색 |
| POST | `rate` | 노드 하나의 rate를 determine(`commit:false`) 또는 set(`commit:true`). 요청 `{chip, node, rate(Hz), state?, commit?}`, 응답 `{engine, ok, rate, via?, runs?, changes?, affected?, errors?, state?, error?, suggest?}`. `via`는 노드가 입력을 통과만 시켜서 대신 설정한 상위 클럭, `runs`는 그 클럭이 실제로 도는지(게이트가 꺼져 있으면 `false`), `changes`는 바뀌는 설정, `affected`는 함께 바뀌는 다른 클럭, `errors`는 새로 생기는 오류. `state`는 `commit:true`일 때만 있음. `suggest`(Hz)는 단위를 잘못 입력한 것으로 보일 때 추정한 값 |
| POST | `change-sequence` | 한 설정에서 다른 설정으로 가는 레지스터 쓰기 순서. 요청 `{chip, from, to, path?}`(`from`, `to`는 설정 전체), 응답은 `RegisterSequence`(`clock`, `rate` 없음). 단계의 `change`는 그 클럭에서 바뀌는 설정 |
| POST | `sequence` | 노드의 클럭을 설정하는 레지스터 쓰기 순서. 요청 `{chip, node, state?, path?}`(`path`는 주소 맵 번호), 응답은 `src/shared/types.ts`의 `RegisterSequence` |
| GET | `memory-map/<chip>` | 클럭 레지스터 블록의 이름, 크기, 주소 맵별 시작 주소. 시뮬레이터가 없으면 `400` |
| POST | `memory-export` | 설정에 해당하는 레지스터 값. 요청 `{chip, state}`, 응답 `{map, registers, notes}` (`registers`는 블록별 `[오프셋, 값]` 목록) |
| POST | `memory-import` | 레지스터 값에 해당하는 설정. 요청 `{chip, state, words: [[주소, 값]...], path?}`, 응답 `{ok, path, used, ignored, state, changes, notes, error?}`. `path`(주소 맵)가 없으면 주소가 가장 많이 맞는 것을 고릅니다 |
| POST | `pll` | PLL 내부 설정(`params`)이나 확산 스펙트럼(`spread`: `freq` Hz, `depth` ppm)을 바꿨을 때의 주파수와 저장할 전체 설정. `src/shared/types.ts`의 `PllResult` 참고 |
| POST | `preset` | `chips/defaults/<driver>/<preset>/`를 라이브러리에 적용한 UI 상태. 요청 `{chip, preset, state?}`, 응답 `{preset, state, changes}` (`changes`는 이전 `state` 대비) |
| GET | `projects` | 저장된 프로젝트 목록 (`name`, `chip`, `modified`). 자동 저장 파일은 제외 |
| GET | `project/<name>` | 프로젝트를 열어 칩 정의에 맞게 정규화한 상태를 반환 |
| PUT | `project/<name>` | 프로젝트 저장 |
| DELETE | `project/<name>` | 프로젝트 삭제 |
| POST | `project-export` | 설정을 프로젝트 파일의 글로 바꿈. 요청 `{chip, state}`, 응답 `{text}` |
| POST | `project-import` | 프로젝트 파일의 글을 읽음. 요청 `{text}`, 응답은 `project/<name>`과 같고 이름은 비어 있음. 저장하지 않으며, 파일에 없는 설정도 `warnings`에 넣음 |
| GET | `autosave/<chip>` | 해당 칩의 마지막 세션 (없으면 `404`) |
| PUT | `autosave/<chip>` | 마지막 세션 저장 |
| GET | `layout/<name>` | 저장된 노드 배치. 없으면 `404` |
| PUT | `layout/<name>` | 노드 배치 저장 |
| DELETE | `layout/<name>` | 저장된 배치 삭제 (기본 배치로 복귀) |

### POST evaluate

요청:

```json
{ "chip": "my-chip", "state": { "PLLM": 8, "VCO": 336, "SYSCLK": "PLLP" } }
```

응답은 [clock-model.md](clock-model.md)의 "결과" 형식입니다. 알 수 없는 칩이거나 `state`가 객체가 아니면 `400`입니다. `state`에 없는 노드는 기본값을 씁니다.

### POST decode

레지스터에 쓴 값을 노드 값으로 풀어 줍니다. 상태는 백엔드에 저장하지 않으므로 클라이언트가 결과를 자기 상태에 반영하고 다시 `evaluate`를 호출합니다.

```json
{ "chip": "my-chip", "register": "RCC_CFGR", "value": 37890 }
```

```json
{ "changes": { "SYSCLK": "PLLP", "HCLK": 1, "PCLK1": 4, "PCLK2": 2 },
  "errors":  [ { "field": "SW", "msg": "reserved encoding 3" } ] }
```

`value`는 0 ~ 0xFFFFFFFF의 정수여야 하고, 알 수 없는 칩이나 레지스터이면 `400`입니다. `errors`에 있는 필드의 노드는 `changes`에 들어 있지 않습니다.

### POST solve

목표 주파수에서 설정을 역산합니다. 본문은 `chip`과 [solver.md](solver.md)의 요청 필드(`targets`, `fixed`, `state`, `max_solutions`, `max_error`)입니다.

```json
{ "chip": "my-chip", "targets": [ { "node": "SYSCLK", "freq": 100000000 } ], "max_solutions": 2 }
```

결과는 `solutions`(각각 `state`, `freq`, `changes`, `targets`, `error`), `exact`, `tolerance`, `truncated`입니다. 해가 없으면 `solutions`가 빈 배열이고 오류가 아닙니다. 없는 노드, 0 이하의 주파수 등 잘못된 요청은 `400`입니다. 백엔드는 상태를 저장하지 않으므로 해를 적용하는 것은 클라이언트이고, 적용한 설정은 평소처럼 `evaluate`로 확인됩니다.

### 프로젝트와 자동 저장

프로젝트는 한 칩의 **설정값(노드 상태)** 입니다. 노드 위치(레이아웃)는 포함하지 않고 따로 저장합니다.

```
PUT project/my-board
{ "chip": "my-chip", "state": { "PLLM": 4, "PLLSRC": "HSI" } }
→ { "ok": true, "warnings": [ { "id": "BOGUS", "msg": "unknown node, ignored" } ] }

GET project/my-board
→ { "name": "my-board", "chip": "my-chip", "state": { ...모든 노드... }, "warnings": [] }
```

- 파일은 `projects/<name>.json`이고 형식은 `{ "format": "clockcfg-project", "version": 1, "chip": ..., "state": {...} }`입니다. 칩의 노드 이름이 들어 있으므로 폴더 전체를 git에서 제외합니다. 다른 사람에게는 **Export file**로 만든 파일을 줍니다.
- 저장과 열기 모두 코어의 `normalize_state`를 거칩니다. 기본값에서 시작해 유효한 값만 덮어쓰고, 모르는 노드는 버리고, 타입이 틀린 값(mux에 없는 선택, 숫자가 아닌 값)은 기본값으로 되돌리며 `warnings`에 알립니다. 범위를 벗어난 값은 사용자가 직접 입력한 것과 같으므로 그대로 유지하고 평가 단계에서 오류로 표시합니다.
- 칩 정의가 바뀌어 노드가 늘거나 줄어도 오래된 프로젝트가 열립니다. 없는 칩이면 `404`, 프로젝트 파일 형식이 아니면 `400`입니다.
- 칩의 `state_version`보다 오래된 **프로젝트**는 저장된 값을 유지하고 `warnings`로 알립니다. 오래된 **자동 저장**은 칩 기본값으로 바뀌고 프로젝트와의 연결도 끊깁니다(그대로 저장해 프로젝트를 덮어쓰지 않도록).
- 이름은 `[A-Za-z0-9_-]` 64자 이하이고 `_`로 시작할 수 없습니다. `_`로 시작하는 이름은 자동 저장용으로 예약되어 있습니다.
- **자동 저장**은 `projects/_autosave_<chip>.json`에 같은 형식으로 쓰고, 현재 열려 있는 프로젝트 이름(`project`)도 함께 기록합니다. 프로젝트 목록에는 나타나지 않습니다.

### PUT layout/\<name\>

```json
{ "HSI": { "x": 20, "y": 20 }, "HSE": { "x": 20, "y": 140, "port": false } }
```

모든 값은 숫자 `x`, `y`를 가진 객체여야 하고, 아니면 `400`입니다. 파일은 XML로 `layouts/<name>.layout.xml`에 저장합니다(형식은 [clock-model.md](clock-model.md)의 layout.xml). 임시 파일(`*.tmp`)에 쓴 뒤 이름을 바꾸므로, 쓰는 도중에 종료되어도 기존 파일이 깨지지 않습니다.

GET은 XML이 없으면 이전 버전의 `<name>.layout.json`을 읽습니다. XML이 깨져 있으면 `500`이고 화면은 기본 배치를 보여 주며 사유를 알립니다. DELETE는 둘 다 지웁니다.

## 칩 정의 오류

칩 정의 파일이 잘못되면 칩을 쓰는 모든 요청(`chip`, `evaluate`, `decode`, 프로젝트 저장·열기)이 `500`과 함께 어느 파일의 무엇이 문제인지 돌려줍니다.

```json
{ "error": "invalid chip description: my-chip/bus.yaml: node 'PCLK1': unknown or missing input 'in'" }
```

칩 파일은 요청 때마다 수정 시각과 크기를 확인해서 바뀌었을 때만 다시 읽습니다. 앱을 다시 시작하지 않아도 다음 요청부터 반영되고, 고치다 만 상태도 위 오류로 바로 보입니다.

## 입력 검증

- 칩, 프로젝트, 레이아웃 이름은 `[A-Za-z0-9_-]`, 64자 이하만 허용합니다. 디렉터리 밖의 파일에 접근할 수 없습니다.
- 화면에서 온 값은 `src/lib/backend.ts`에서 타입을 검사합니다.
- IPC 요청은 앱의 `index.html`에서 온 것만 처리합니다.
