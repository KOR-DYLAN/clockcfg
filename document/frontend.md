# Frontend

`renderer/`의 `index.html`, `style.css`와 `src/renderer/`의 TypeScript Module이다. Framework와 Bundler 없이 `tsc`가 만든 ES Module(`dist/web/`)을 Page가 직접 읽는다.

| 파일 | 역할 |
|---|---|
| `main.ts`, `loader.ts` | 시작, Chip Load |
| `store.ts` | 화면 상태(`app`)와 Chip에 대한 질의 |
| `controller.ts` | 값 변경 → Evaluate → 다시 그리기 |
| `diagram.ts`, `node-view.ts` | Sheet 그리기, Node 모양과 조작 |
| `widgets.ts` | 설정 Editor(값, mux 입력, on/off, PLL Ratio). Diagram·Tree·Detail Panel이 같이 씀 |
| `tree-view.ts`, `tree-drag.ts` | Tree 화면과 줄 Drag |
| `sequence-dialog.ts` | Register 설정 순서 창 |
| `history.ts` | 설정 Undo/Redo |
| `routing.ts` | Wire 경로, 교차 arc, 분기점 (DOM 없음, Test 대상) |
| `detail.ts`, `sidebar.ts`, `pins.ts` | 선택 Node Panel, Summary·오류, 고정한 Clock |
| `projects.ts`, `solver-dialog.ts`, `modal.ts` | Dialog와 자동 저장 |
| `layout-edit.ts` | Drag 편집, Undo, 저장, 화면 이동 |
| `zoom.ts` | 확대/축소 |
| `api.ts`, `dom.ts`, `format.ts` | Backend 호출, 요소 생성, 숫자 표기 |

## 상태

`store.ts`의 `app` 객체 하나가 화면 상태를 가진다.

| Field | 내용 |
|---|---|
| `chip`, `chipName` | Chip 정의와 이름 |
| `state` | 사용자가 고른 값 (`{node id: value}`), Backend로 보내는 대상 |
| `positions` | Node 좌표 `{id: {x, y, port?}}` |
| `result` | 마지막 Evaluate 결과 |
| `sheet`, `selected`, `view` | 보고 있는 Sheet, 선택한 Node, 화면(`diagram`/`tree`) |
| `project`, `savedSnapshot` | 열려 있는 Project 이름과 마지막 저장 시점의 Snapshot |
| `undo`, `layoutDirty`, `editing`, `panKey` | Layout 편집과 화면 이동 |
| `zoom` | Diagram 배율 (1 = 100%) |

## Rendering

`diagram.ts`의 `build()`는 Chip이 Load될 때와 Sheet를 바꿀 때 **현재 Sheet의 Node만** SVG로 만든다. 이후 값이 바뀌어도 SVG를 다시 만들지 않고 Text와 Class만 갱신한다(`paint()`, `paintDiagram()`). 입력 Widget의 Focus가 유지되는 이유다.

큰 Chip은 Sheet 하나에 SVG 요소가 만 개 이상이라, 요소를 바꿀 때마다 Browser가 Sheet 전체를 다시 Layout한다. 그래서 다음을 지킨다.

- Text, Attribute, Class는 값이 바뀐 것만 쓴다(Label의 live/err 상태, Wire 경로, Node 위치).
- Wire는 선택되지 않은 층과 선택된 층 두 개로 나누고, 상태가 바뀐 선만 층을 옮긴다.
- Label의 Event는 Label마다 달지 않고 Node 층에서 한 번에 받는다.
- Drag 중의 Layout 계산은 화면 Frame마다 한 번만 한다(`layoutSoon()`).
- Node id 조회와 "이 Node를 쓰는 Node" 목록은 Chip을 Load할 때 한 번 색인한다(`store.ts`).

### Node 모양

| 종류 | 모양과 조작 |
|---|---|
| source | 둥근 알약 + Sine Wave 기호. 범위가 있으면 MHz 입력 |
| mux | 입력이 4개 이하면 사다리꼴 안에 입력마다 한 줄이고 **줄을 Click해 선택**한다. 더 많으면 선택한 입력만 보이는 **Dropdown**(목록에 입력별 주파수 표시)이다 |
| divider / multiplier | 큰 `÷` / `×` 기호 + 값(Dropdown 또는 숫자) |
| pll | 상자 안의 원과 `PLL` 글자 + 출력 주파수 MHz 입력(0이면 꺼짐) |
| gate | Switch. Click(또는 Enter)으로 ON/OFF |
| mulcond, out | Clock 파형 기호. mulcond는 현재 배수(`×1`/`×2`) |

Node 폭은 180px이고 긴 이름은 가운데를 줄인다(Mouse를 올리면 전체 이름). 크기는 `src/shared/node-layout.ts`에 있고 chipgen과 같이 쓴다.

상자는 바깥부터 다음 순서다. 무엇을 묶을지는 `src/shared/structure.ts`가 Node의 종류와 연결만 보고 정하며, Chip·Sheet·Clock 이름은 쓰지 않는다.

- `groups`: 이름이 붙은 띠. `plls`(Divider로 기술한 PLL)는 이름이 붙은 점선 상자
- **PLL Cell**: PLL과 그 출력을 나누는 Divider. Divider는 PLL 아래에 들여 쓰고, PLL 아래쪽에서 나온 선으로 잇는다
- **Clock 묶음**: 선으로 이어지거나 같은 `hw`를 가진 Node(selector → Divider → gate)

### Wire와 Port

- 같은 Sheet의 연결은 직각 선으로 그린다. mux에서 선택되지 않은 입력은 흐린 점선이다.
- **교차와 분기**(`routing.ts`): 다른 Clock의 선이 교차하면 가로선이 arc로 넘어가고, 같은 Clock이 갈라지는 곳에는 점을 찍는다. 같은 열을 지나는 다른 Clock의 세로선은 12px씩 떨어뜨려 겹치지 않게 한다. 선이 Node를 피해 가지는 않는다.
- **Port**: Port인 Node를 쓰는 쪽은 선 대신 입력 Pin 앞에 Label(`HSE 8 MHz`)을 둔다. source는 기본으로 Port이고, 다른 Sheet에서 오는 입력도 Label이 된다. Dropdown mux는 선택한 입력의 Label 하나만 있고, 선택을 바꾸면 Label도 바뀐다. 줄이 있는 mux도 선택한 입력의 Label만 보인다. PLL과 그 Divider 사이는 Port 여부와 관계없이 선이다. Chip YAML의 `"port": true|false`나 Detail Panel의 **Show as port**로 바꾼다. Panel에서 바꾼 값은 Layout과 함께 **Save layout**으로 저장된다. clk_sim Chip은 PLL, PLL·Source의 Divider, 사용하는 곳이 많은 Clock이 Chip 정의에서 Port로 지정되어 있다([driver-api.md](driver-api.md)).
- Label 글자는 15자 안쪽으로 줄이고(`osc… 32.768 kHz`).
- Label을 Click하면 원본 Node로 이동하고, Mouse를 올리면 원본과 모든 Label이 강조된다. 원본 Node 오른쪽의 작은 깃발 숫자는 사용하는 곳의 수다.
- **연결 강조**: Node를 선택하면 그 Node로 들어오고 나가는 Wire와 Label, 반대쪽 Node의 테두리가 주황색으로 강조된다.
- **주파수 설정(Determine/Set)**: 선택한 Node에 원하는 주파수를 넣으면 Driver(없으면 Solver)가 설정을 정한다. Source와, Clock의 일부인 mux를 뺀 모든 Node에 있으며 말단 gate에서도 된다. 통과만 하는 gate는 상위 Clock을 대신 설정하고 그 이름을 알려 준다. 결과에는 입력한 주파수와의 차이, 바뀐 설정, 함께 바뀐 다른 Clock, 새 오류가 나온다. Determine은 같은 내용을 적용하지 않고 미리 보여 준다. gate가 꺼져 있으면 켜지 않고 **Turn on** Button을, 정확히 맞지 않으면 **Find a closer rate with Solve…** Button을 보여 준다. 이후 설정이 바뀌면 이 내용은 사라진다.
- **오류 표시**: `errors`에 있는 Node는 빨간 테두리와 빨간 주파수가 되고, 우측 Panel에 사유(입력한 값, 이유, 가능한 범위)가 나온다. Hz나 kHz로 입력한 것으로 보이면 **Use 1600 MHz** 같은 Button이 함께 나오고, 누르면 그 값으로 바뀐다. Determine/Set 줄도 같다. 변경 강조(주황)와 겹치면 빨간색이 우선한다.
- **오류 개수**: 오류가 있으면 위쪽 끝에 빨간 `2 errors` Button이 나오고, 누를 때마다 다음 오류 Node로 이동해 선택한다. 오류 목록은 Summary 위에 있고, 오류 때문에 멈춘 Clock의 수(`stops 114 clocks behind it`)를 함께 보여 준다. 꺼 둔 Clock과 그 뒤의 Clock은 세지 않는다(`src/shared/stopped.ts`).
- **Summary와 고정**: Chip 정의의 `summary` Clock이 나오고, Detail Panel의 **Pin**으로 다른 Clock을 맨 위에 추가한다. 고정한 목록은 Panel을 Scroll해도 화면에 남는다(`position: sticky`, 창 높이의 40%까지). `×`로 뺀다. 이름을 누르면 그 Node로 이동한다. 목록은 Project가 아니라 이 PC에 Chip별로 저장한다(`localStorage`의 `clockcfg.pins.<chip>`).

### 배율

Sheet를 열면 전체가 보이도록 맞추되 50%보다 작게 줄이지는 않는다(글자를 읽을 수 있는 하한). **Fit**은 Sheet 전체가 보일 때까지 5%까지 줄인다.

**간략 보기**: 50%보다 작으면 Node에 이름과 주파수만 크게 나온다. 종류는 바탕색으로, 멈춘 Clock은 점선 테두리로 구분하고, Label에는 원본 이름만 남는다. 값은 Node를 선택해 Detail Panel에서 바꾼다. 두 모습을 모두 그려 두고 `#canvas.brief`(`zoom.ts`)로 CSS가 고르며, 이름을 두 줄로 나누고 글자 크기를 정하는 것은 `src/shared/brief-label.ts`이다.

## Toolbar와 Status Bar

- **Toolbar**는 창 폭과 상관없이 한 줄인다(`src/renderer/toolbar.ts`). 자리가 모자라면 `data-fold` 번호가 낮은 것부터(Memory, Compare, Undo/Redo) `…` Menu로 접힌다. Menu 항목은 접힌 Button을 대신 누를 뿐이라, Button의 동작은 한 곳에만 있다.
- **Version**은 창 제목에 나온다. `package.json`의 `version`을 main이 preload에 넘기고, Page가 제목에 붙인다.
- **Status Bar**는 창 맨 아래에 고정되어 있어 메시지가 나와도 화면이 밀리지 않는다(`setStatus`). 오류는 빨간 바탕이고, 잘린 글은 Mouse를 올리면 전부 보인다.

## Project (설정 저장/불러오기)

Toolbar 왼쪽의 Project 이름과 **New / Open / Save / Save as** Button이다. Layout 저장(Save layout)과는 별개다.

- 이름 옆의 `●`는 마지막으로 저장한 내용(또는 이름이 없으면 기본값)과 달라졌다는 표시다. 비교는 Node 값 전체의 Snapshot String으로 한다.
- **Save**(Ctrl+S)는 열려 있는 Project에 덮어쓴다. 이름이 없으면 Save as로 넘어간다. **Save as**는 이름을 검사하고, 이미 있는 이름이면 한 번 더 눌러야 덮어쓴다.
- **Open**은 저장된 Project 목록(Chip, 수정 시각)을 보여 준다. 삭제는 두 번 눌러야 한다. 다른 Chip의 Project를 열면 Chip을 바꿔서 불러온다.
- **Export file**(Save as 창)은 저장 여부와 상관없이 지금 설정을 파일로 낸다. 형식은 `projects/`의 파일과 같다. **Open file**(Open 창, 끌어다 놓기도 가능)은 그 파일을 이름 없는 설정으로 열어 기존 Project를 덮어쓰지 않고, 저장할 때 파일 이름을 제안한다. Chip 정의와 맞지 않는 값이나 빠진 설정은 창에 모두 보여 준다.
- 저장하지 않은 변경이 있는 상태에서 New, Open, Chip 변경을 하면 버릴 것인지 먼저 묻는다.
- **자동 저장**: 값이 바뀔 때마다 400 ms Debounce로 `autosave/<chip>`으로 쓴다. Chip을 열 때 이것을 먼저 복원하고, 기록된 Project 이름이 있으면 Disk의 Project와 비교해서 저장 여부(`●`)를 다시 계산한다. 저장 파일의 `state_version`이 Chip의 `state_version`보다 낮으면(Node 구조나 기본 Clock이 바뀐 경우) 저장 내용은 쓰지 않고 Chip 기본값만 연다. 창을 닫기 직전의 변경은 `beforeunload`에서 Sync IPC로 쓴다. Chip이 바뀌어도 엉뚱한 Chip에 쓰지 않도록 예약 시점의 Chip과 상태를 Capture한다.
- Modal은 `<div>` 기반이다. `Esc`나 바깥 Click으로 닫는다.

## Compare (설정 비교)

Toolbar의 **Compare**는 두 설정을 나란히 보여 준다(`src/renderer/compare-dialog.ts`, 비교는 `src/shared/compare.ts`). 양쪽에서 현재 설정, 이 Chip의 Project, Preset, Memory Dump를 고른다. 처음에는 열린 Project(없으면 Preset)와 현재 설정을 비교하고, 그다음부터는 마지막 선택을 기억한다.

- **Settings**: 값이 다른 설정. PLL의 Ratio는 저장된 값이 아니라 Evaluate 결과에서 실제로 쓰는 값으로 비교하고, 한쪽이라도 꺼졌거나 오류가 난 PLL이면 Ratio는 보이지 않는다.
- **Clocks**: 양쪽을 각각 Evaluate해서 rate가 다른 Clock과 그 차이. 같은 값을 다음 Node로 넘기기만 하는 mux와 Divider는 뺀다.
- 한쪽이 현재 설정이면 **Use**로 다른 쪽의 설정 하나를, **Use all**로 전부를 가져온다. Undo로 되돌릴 수 있다.
- **Register sequence…**는 왼쪽 설정으로 동작 중인 Board를 오른쪽 설정으로 바꾸는 Register 쓰기 순서를 보여 준다. 방향은 ⇄로 바꾼다. 순서를 정하는 규칙은 [driver-api.md](driver-api.md#register-설정-순서)에 있다.
- 이름을 누르면 그 Node를 보여 준다. **Copy**는 모든 차이를 Spreadsheet에 붙일 수 있는 표로 복사한다. **Save CSV**는 같은 내용을 파일로 저장한다. 설정과 Clock을 한 표에 담고 `Kind` 열로 구분하며, 주파수는 Hz이다. Filter와 화면의 500줄 제한은 적용하지 않는다(`src/shared/csv.ts`).

## Solve (목표 주파수)

Toolbar의 **Solve** Button이 Dialog를 연다. 목표 행(Node + MHz), **Add target**, "Keep these settings fixed" Check 목록이 있고, **Solve**를 누르면 `POST solve`를 호출해 결과를 Card로 보여 준다([solver.md](solver.md)). Card의 **Apply**는 해의 `state`를 현재 설정에 덮어쓰고 Node 입력창을 동기화한 뒤 Evaluate한다. 일반 편집과 같은 경로라서 Project의 수정됨 표시와 자동 저장이 그대로 동작한다. Dialog는 Project Dialog와 같은 Modal을 쓰고, 넓은 폭이 필요해서 `wide` Class를 잠깐 붙인다.

## Tree (Clock Tree 편집)

**Diagram / Tree** Button으로 가운데 화면을 바꾼다. Detail Panel, Summary, 오류 목록은 그대로 보이고 선택한 Node도 공유한다(`src/shared/clock-tree.ts`, `src/renderer/tree-view.ts`).

- 각 Clock은 지금 실제로 쓰는 입력 아래에 놓인다. 같은 `hw`를 가진 Node(selector, divider, gate)는 한 줄로 합쳐진다. 주파수는 세트의 마지막 Node 값이다.
- **Source 바꾸기**: Clock 이름을 잡아 다른 Clock 줄에 놓거나 Source 목록에서 고른다. Drag하는 동안 놓을 수 있는 줄만 진하게 보인다. 놓을 수 있는 곳은 그 mux의 입력인 Clock뿐이고, 자기 하위 Clock에는 놓을 수 없다. `Esc`로 취소한다. Browser의 drag and drop 대신 pointer Event를 써서(`tree-drag.ts`) X11 전달 화면에서도 동작한다.
- **값 바꾸기**: Divider/Multiplier, Source와 PLL 주파수(MHz), PLL Ratio, gate와 PLL의 on/off를 줄에서 바로 바꾼다. `Enter`를 누르거나 칸을 벗어나면 적용된다.
- **PLL Ratio**의 칸은 Library가 알려 준 Field대로 PLL마다 다르게 나온다. 꺼진 PLL은 가능한 Ratio가 될 때까지 입력한 값을 칸에 두었다가, 가능해지면 켠다. `POST pll`로 확인한 주파수와 입력한 Ratio를 함께 저장하므로 Ratio가 그대로 유지된다. 주파수(MHz)를 직접 바꾸면 Ratio는 Simulator가 고른다.
- **주파수 Formula**: Node를 고르면 Detail Panel에 그 Node의 식, Source부터 숫자를 넣은 전체 식과 결과, 거쳐 온 Node별 주파수가 나온다. 중간에 꺼진 Node가 있으면 그 Node를 알려 준다. Chip 정의에 없는 고정 Divider는 입출력 주파수의 비로 찾는다. 식의 결과가 Simulator의 주파수와 다르면 두 값을 모두 표시한다.
- **Spread Spectrum(SSC)**: 지원하는 PLL이 켜져 있으면 Detail Panel에 나온다. Modulation 주파수(kHz)와 Depth(%)를 넣으면 Library가 가장 가까운 Field 값을 찾고, Field를 직접 바꿀 수도 있다. 켜져 있으면 Tree에 `SSC 31.25 kHz 1 %`처럼 표시된다.
- **주파수**는 Diagram과 같은 실제 출력이다. 상위 gate가 꺼지면 하위 Clock도 `off`이고, 괄호 안에 gate를 무시한 설정 주파수(`freq_hw`)를 보여 준다.
- **상태**: `on`, `off`(자기 gate나 PLL이 꺼짐, 또는 주파수가 없는 Source), `no input`(자신은 켜져 있지만 상위 Clock이 멈춤), `PLL off`(PLL은 꺼졌지만 Simulator가 출력 주파수를 보고함).
- 돌지 않고 쓰는 곳도 없는 Source는 맨 아래에 번호 순서로 놓는다.
- 이름 Filter(**Ctrl+F**)는 맞는 줄(굵게)과 그 상위 줄(흐리게)을 남기고, 개수는 맞는 줄만 센다.
- Click하면 선택(Detail Panel), 두 번 Click하거나 `Enter`를 누르면 Diagram에서 그 Node를 보여 준다.
- Keyboard: `↑` `↓` `Home` `End`로 이동, `→` `←`로 펴고 접기(또는 하위·상위로 이동), `Space`로 선택한다.
- **Copy text**는 보이는 줄을 Text로 복사한다. 형식: `이름(깊이당 4칸 들여쓰기)  rate: 3,200,000,000 [Hz], 설정...`. 꺼진 Clock은 `rate: 0`이고 뒤에 `set to ... [Hz]`가 붙는다.
- **Save CSV**는 모든 Clock을 파일로 저장한다(`src/shared/clock-list.ts`). Filter나 접힌 줄과 상관없이 전부 들어간다. Clock마다 한 줄이고 순서는 Tree와 같으며, 열은 이름, 단계(`Level`), Source, 상태, 주파수, gate를 무시한 설정 주파수(`Set to`), Divider, Multiplier, PLL Ratio, min/max, 오류다. 주파수는 Hz이고, Spread Spectrum 값은 켜져 있을 때만 나온다.

줄은 Clock마다 한 번만 만들고, Evaluate할 때마다 바뀐 글자만 고친다. mux 입력 목록은 열 때 채운다.

## Register 설정 순서

Node를 선택하고 Detail Panel의 **Register sequence…** 를 누르면 그 Clock을 현재 설정대로 만드는 Register 쓰기 순서가 나온다(`sequence-dialog.ts`). Source를 제외한 모든 Node에서 쓸 수 있고 Simulator Library가 필요하다.

- **표기**: Plain text, C, U-Boot(`mw.l`), TRACE32(`Data.Set`), devmem, OpenOCD(`mww`). 마지막에 고른 표기를 기억한다. 표기를 추가하려면 `src/shared/register-format.ts`의 `SEQUENCE_FORMATS`에 항목을 하나 넣는다.
- **색상**: 명령, 주소, 값, Comment를 색으로 구분한다(`tokenize`). **Copy** Button과 `Ctrl+C`는 색 없는 일반 Text만 복사한다.
- **순서**: PLL부터 그 Node까지다. Check를 끄면 이미 설정된 Clock(예: 돌고 있는 PLL)을 뺄 수 있다. PLL을 다시 설정하면 같이 멈추는 Clock 수를 아래에 알려 준다.
- **Address Map**: Bus Master마다 주소가 다른 Chip은 어느 쪽에서 쓰는지 고른다.
- 경로에서 꺼져 있는 gate는 켜는 것으로 출력하고 그 사실을 알려 준다. 꺼져 있는 PLL은 켜지 않는다.

## 설정 Undo/Redo

위쪽 **Undo / Redo**(Ctrl+Z, Ctrl+Y)는 설정 변경(값, Drag, Preset, Solve)을 되돌린다(`history.ts`). 한 설정을 1초 안에 이어서 바꾼 것은 한 단계다. Chip을 바꾸면 비워진다. Layout 편집 중의 Ctrl+Z는 Node 이동을 되돌린다.

## Node 선택과 Detail Panel

Node를 Click하면 선택되고(파란 테두리) 우측 Panel 맨 위에 상세 정보가 나타난다. 빈 곳을 Click하거나 `Esc`, Panel의 ×로 닫는다. Sheet를 바꿔도 선택은 유지된다.

- **꺼진 PLL**: Chip에 따라 꺼진 PLL이 입력을 그대로 내보낸다. 이때 주파수 뒤에 `(bypass)`를 붙인다(Node Card, Summary, Detail Panel, Tree, 검색, 입력 선택 목록). 사용률은 표시하지 않는다.
- **PLL 주파수**: Detail Panel에서는 다른 Clock과 같은 `Set` 줄 하나로 정한다. 칸에는 현재 설정이 나오고, 꺼진 PLL에 주파수를 넣으면 켜진다.
- **Clock 한도**: Node Card 오른쪽 아래에 허용 범위가 짧게 표시된다(`100–432 MHz`, `≤ 168 MHz`, 모르면 `?`). Mouse를 올리면 Min/Max clock이 나온다. Library가 없는 Chip에서는 직접 입력하는 Source(HSE)와 PLL의 입력 가능 범위를 대신 보여 준다. 한도를 벗어난 Node는 주파수와 함께 빨갛게 바뀐다. Panel에는 Min/Max clock(모르면 `unknown`)과, 최대값을 알면 현재 값이 그 몇 %인지가 나온다.
- **Register**: 선택한 Node와 연결된 Field가 있는 Register를 모두 보여 준다. Register마다 주소, 값(hex 입력), Reset Button, Field 표가 있고, 선택한 Node의 Field는 굵게 강조된다.
  - map Field는 Dropdown(`/4  (101)`), direct Field는 숫자 입력이다. 오른쪽에는 현재 Bit 값을 이진수로 보여 준다.
  - 값을 바꾸면 해당 Bit만 바꾼 새 Register 값을 만들어 `POST decode`로 보내고, 돌아온 `changes`를 Node 상태에 반영한 뒤 Evaluate한다. hex 입력도 같은 경로다. 그래서 Register 편집과 Node 입력창 편집은 항상 같은 상태를 가리킨다.
  - 예약된 Bit Pattern은 Status Bar에 오류로 표시되고 Node는 바뀌지 않는다. Bit 폭을 넘는 숫자나 잘못된 hex는 Backend에 보내지 않고 거절한다.
  - 입력 중인 칸은 Evaluate 결과가 와도 덮어쓰지 않는다.
- Bit 배치와 변환 규칙은 Frontend에 없다. 선택지와 현재 선택은 Backend가 `evaluate` 결과로 내려 준다.

## 화면 이동 (Pan)

draw.io처럼 **Space를 누른 채 Drag**하면 화면이 이동한다. Mouse 가운데 Button Drag도 같은 동작이다.

- Space를 누르면 Cursor가 손바닥 모양으로 바뀌고, 누르는 동안 Node Drag와 입력 Widget 조작이 막힌다(Capture 단계에서 Event를 가로챔).
- 입력창이나 Dropdown에 Focus가 있을 때의 Space는 무시해서 평소 입력이 방해받지 않는다.
- 이동은 Canvas 영역의 `scrollLeft/scrollTop`을 바꾸는 방식이다. SVG는 마지막 Node보다 가로 400px, 세로 300px 더 크게 만들어서 바깥 여백까지 이동할 수 있다(무한 Canvas는 아니다).
- Trackpad나 Wheel Scroll은 Browser 기본 동작 그대로다.

## Keyboard와 창

- **Diagram**: Node를 누르거나 Tab으로 Diagram에 들어가면 **방향키**로 가까운 Node로 이동한다(`src/renderer/diagram-keys.ts`, 고르는 규칙은 `src/shared/nearest.ts`). 선택된 Node가 없으면 화면에 보이는 첫 Node에서 시작한다. **Enter**는 gate를 켜고 끄며, 다른 Node는 값 입력란으로 들어간다. 입력을 줄마다 보여 주는 mux는 오른쪽 Panel의 Input으로 간다. 입력란에서 **Esc**를 누르면 Diagram으로 돌아오고, 한 번 더 누르면 선택이 풀린다.
- **Dialog**: 열려 있는 동안 뒤의 화면은 `inert`라서 Tab이 Dialog 안에서만 돈다. 닫으면 열기 전에 있던 곳으로 Focus가 돌아간다.
- **창**: 크기, 위치, 최대화 여부를 닫을 때 `userData/window.json`에 저장하고 다음에 그대로 연다(`src/lib/window-state.ts`). 있던 모니터가 없으면 크기만 유지한다. 최소 크기는 800 × 500이다.

## Node 검색

Diagram 위쪽의 검색란(**Ctrl+F**)은 모든 Sheet에서 Node를 이름으로 찾는다(`src/renderer/find-box.ts`, 순서는 `src/shared/find-nodes.ts`). id와 label을 찾고, 단어를 띄어 쓰면 모두 들어 있는 Node만 남는다. 이름 전체, 이름의 앞부분, 이름 속 단어의 앞부분, 나머지 순으로 나온다. 위아래 키로 고르고 Enter나 Click으로 그 Sheet의 Node로 이동해 선택한다. 다시 Ctrl+F를 누르면 마지막 검색이 고른 항목부터 이어진다. Tree 화면에서 Ctrl+F는 Tree의 이름 Filter다.

## 확대/축소 (Zoom)

Diagram 오른쪽 아래의 `− 100% + Fit` 상자, **Ctrl + Wheel**(Trackpad pinch 포함), **Ctrl + `+` / `-` / `0`** 으로 10%~200% 사이에서 배율을 바꾼다.

- Wheel은 Cursor 아래의 점, Button과 키는 화면 가운데를 고정한 채 확대/축소한다.
- 배율 표시(`100%`)를 누르거나 Ctrl + 0이면 100%로 돌아간다. **Fit**은 현재 Sheet 전체가 보이게 맞춘다(100%를 넘지 않음).
- 구현은 SVG의 `viewBox`를 Node 좌표 그대로 두고 `width/height`만 배율만큼 바꾸는 방식이다. Node 좌표, 저장되는 Layout, Wire 계산은 배율과 무관하고, Drag 좌표만 배율로 나눈다(`toDiagram()`).
- 배경의 점 Grid도 배율을 따라가며, 점 간격이 8px보다 좁아지면 숨긴다.
- 배율은 Sheet를 바꿔도 유지되고, 저장하지 않는다.

## Sheet

Chip 정의의 Sheet(`chips/<chip>/`의 Sheet 파일)가 둘 이상이면 Canvas 아래에 Sheet 목록과 Tab이 나타난다. Tab을 누르면 해당 Sheet의 Node만 다시 그린다. Sheet 전환 시 편집 Mode는 꺼진다.

- **오류 표시**: 오류가 있는 Node가 속한 Sheet의 Tab 이름 뒤에 빨간 점이 붙는다. 우측 오류 목록 항목은 `[Sheet 이름] Node: 사유` 형식이고, Click하면 그 Node가 있는 Sheet로 이동해 Node를 선택한다.
- Summary Panel과 Evaluate는 Sheet와 무관하게 전체 기준이다.

## Evaluate Request

입력이 바뀔 때마다 `evaluate()`가 호출된다.

- 60 ms Debounce로 연속 입력을 묶어서 한 번만 보낸다.
- Request마다 순번을 매겨, 늦게 도착한 오래된 Response는 버린다.

## Layout 수동 편집

Diagram 위의 **Edit layout**을 켜면 편집 Mode가 된다. 나머지 Layout Button은 편집 중이거나 저장하지 않은 Layout이 있을 때만 보인다.

1. 입력 Widget, mux 줄, Switch, Label의 Mouse Event를 꺼서 Node 어디를 잡아도 Drag할 수 있게 한다.
2. Drag 중에는 Pointer를 Capture하고, 좌표를 10px Grid에 맞춘다(Option으로 해제). 좌표가 바뀔 때마다 Node 위치와 Wire를 다시 계산한다.
3. Drag가 끝나면 이전 전체 Layout을 Undo Stack에 넣는다. 저장된 Layout과 다르면 `dirty`이고 **Save layout**이 켜진다(Undo한 뒤에도 같은 기준).
4. **Save layout**은 `PUT layout/<chip>`으로 저장한다. **Reset layout**은 저장본을 지우고 Chip 정의의 기본 Layout으로 돌아간다. 현재 Layout이 기본과 다르면 먼저 묻고, Undo로 되돌린 뒤 다시 저장할 수 있다.

저장된 Layout(`layouts/<chip>.layout.xml`)이 있으면 Chip을 열 때 그것을 먼저 쓰고, 없으면 Chip의 `layout.xml`을 쓴다. Layout에 없는 Node는 Chip 정의의 기본 좌표로 채운다(Chip 정의에 Node가 추가돼도 기존 저장본이 깨지지 않는다).

SVG의 크기는 가장 오른쪽·아래쪽 Node를 기준으로 정해지고, Canvas 영역이 Scroll된다.

## 닫기 확인

저장하지 않은 Layout이 있는 채로 창을 닫으면 확인 Dialog가 나온다.

## 한계

- 화면 밖의 Node도 모두 그린다. Node가 가장 많은 Sheet(120개)의 요소는 약 2,000개다.
- Project 이름은 영문, 숫자, `_`, `-`만 쓸 수 있다.
- Project에는 Node 위치가 들어 있지 않아서, Layout은 Chip별로 하나만 유지된다.
- Register Field는 Chip 정의에 적은 것만 편집된다. 정의에 없는 Bit는 reset 값으로 고정된다.
- Node의 `limit` 값 자체를 화면에서 편집하는 기능은 없다(Chip YAML에서 수정).
- Label의 위치는 입력 Pin에 고정이라 직접 옮길 수 없다. Node 왼쪽에 약 120px의 여유가 필요하다.
- 다른 Sheet로 나가는 연결은 원본 Node의 깃발 숫자로만 표시된다.
- Wire 경로는 자동 계산뿐이고 직접 편집할 수 없다.
- 여러 Node를 한꺼번에 선택해서 옮기는 기능이 없다.

## Memory 읽기와 내보내기

위쪽의 **Load memory**와 **Export memory**이다(`src/renderer/memory-dialog.ts`, 형식은 `src/shared/memory-text.ts`). Chip Simulator가 있어야 한다. Word는 32-bit little endian이다.

**Load memory**: 붙여 넣거나 파일을 연다(여러 개 가능, 끌어다 놓기 가능). 바뀔 Clock 주파수(**Clocks**)와 설정(**Settings**), 새로 생기는 오류를 먼저 보여 주고 **Apply**로 적용하며, Undo로 되돌릴 수 있다. **Compare…**는 Dump의 설정과 Clock을 현재 설정과 나란히 보여 준다. 내용을 넣은 뒤에는 바깥 Click이나 Esc로 닫히지 않고 **Cancel**로만 닫힌다.

| 입력 | 예 |
|---|---|
| Log | `addr=0x40001000, val=0x12`, `[0x40001000] = 0x12`, `0x40001000 0x12` |
| Dump | `40001000: 00000001 00000200 ...` (U-Boot `md`, GDB `x/4xw`, TRACE32, `hexdump -C`) |
| Intel HEX | `:020000044000BA` ... |
| Binary | 시작 주소를 입력하거나 Block을 고른다. 파일 이름에 `0x40001000`이 있으면 자동으로 채운다 |

- 같은 주소가 여러 번 나오면 마지막 값을 쓴다.
- 애매한 줄은 추측하지 않고 줄 번호와 이유를 보여 준다. 예: `val: 10`은 10진수인지 16진수인지 알 수 없으므로 `0x`를 붙여야 한다.
- Clock Register가 아닌 주소는 쓰지 않고 개수만 알린다.

**Export memory**: 주소와 값, Dump, Intel HEX, Binary(Block 하나)로 복사하거나 저장한다. Clock 설정이 아닌 Bit는 0이므로 동작 중인 Board에 그대로 쓰면 안 된다. Board에 쓸 때는 **Register sequence**를 사용한다.
