# 기능 테스트 명세서

[요구사항 명세서](requirements.md)의 요구사항을 어떤 Test로 확인하는지 정리했다. 거의 모두 Automated Test이며, Automated Test가 없는 것은 [Manual Test](#5-manual-test)에 있다.

## 1. Test 구성

![Test 단계](svg/test-levels.svg)

| 단계 | 대상 | 명령 | Test 수 |
|---|---|---|---|
| T1 Unit | `src/lib`, `src/shared`의 함수. 예제 Chip 사용 | `npm test` | T1과 T2 합쳐 121 |
| T2 Library Integration | 설치된 모든 Chip의 clk_sim Library | `npm test` | |
| T3 GUI | 실제 Electron 앱 | `npm run test:gui` | 32 |
| T4 Driver | clock_simulator의 Driver | 그 Repository의 Test, Chip마다 6 | 12 |

Test 수는 SAMA7G5와 STM32MP25 Library가 있을 때의 값이다. Library Test는 Chip마다 한 번씩 돌고, Library가 없으면 건너뛴다. T4는 clock_simulator Repository의 README를 따른다.

### 합격 기준

- 모든 단계에서 `fail 0`
- 배포 전에는 만든 Package로 T3를 다시 실행해서도 `fail 0`

## 2. Test 절차

![Test 절차](svg/test-procedure.svg)

Windows에서는 GUI Test를 하나씩 돌린다.

```sh
npm run build:ts
node --test --test-concurrency=1 dist/node/gui/*.test.js
```

Package를 Test할 때는 `CLOCKCFG_APP`에 실행 파일의 경로를 넣는다. 자세한 방법은 [Build 가이드](../guide/build.md)에 있다.

### GUI Test 하나의 동작

![GUI Test](svg/test-gui-sequence.svg)

## 3. Test Case: Unit, Integration

`Automated Test`의 파일은 `src/test/<name>.test.ts`이다. `<chip>:`이 붙은 Test는 Chip마다 돈다.

### Chip과 화면 Data

| ID | 입력 / 동작 | 기대 결과 | Automated Test |
|---|---|---|---|
| TC-01 | 여러 파일로 나뉜 Chip 정의 | 하나로 합쳐지고 Sheet가 붙음 | loader: `a chip merges its files` |
| TC-02 | 잘못된 Chip 파일들 | 파일 이름과 원인이 든 오류 | loader: `broken files are reported with the file name` |
| TC-03 | 없는 Node를 가리키는 PLL, Group | 오류 | loader: `PLL groups name real nodes of the right type`, `node groups name nodes of their own sheet` |
| TC-04 | 다른 Sheet 참조, 위험한 이름 | 참조는 허용, 이름은 거부 | loader: `cross-sheet references, unknown and unsafe names` |
| TC-05 | 실행 중 Chip 파일 수정 | 다음 Request부터 새 내용 | loader: `ChipStore re-reads changed files` |
| TC-06 | Layout XML 읽기, 잘못된 XML | 좌표를 얻음 / 원인을 알림 | layout-xml: `reads nodes with and without sheets, comments ignored`, `says what is wrong` |
| TC-07 | 생성된 Layout | Node가 겹치지 않고 묶음이 유지됨 | layout-smoke: `<chip>: nodes do not overlap, clocks and PLL cells stay together` |
| TC-08 | 처음 보는 Chip의 Tree | 알맞은 Sheet로 나뉨 | layout-smoke: `a chipset nobody has seen gets sensible sheets` |
| TC-09 | `src/`에서 Chip 이름 검색 | 없음 | layout-smoke: `no chipset is named in the code` |
| TC-10 | Wire Routing | 교차하면 뛰어넘고, 같은 Clock은 이어짐 | routing: `a wire jumps over another clock it crosses`, `wires of one clock are connected, not crossing` |
| TC-11 | Tree 만들기, 거르기, 접기 | 모든 Clock이 한 번씩 나옴 | clock-tree: `the tree of a whole chip has every clock once`, `filter and collapsed clocks` |
| TC-12 | Node 찾기 | 단어가 모두 있는 Node, 가장 맞는 것부터 | find-nodes: `the best fit comes first`, `every word has to be there, in any order, also in the label` |
| TC-13 | 방향키 | 그 방향의 가까운 Node | nearest: `arrows go along rows and columns` |
| TC-14 | Node보다 긴 이름 | 단어 사이에서 줄을 나누고 글자 크기를 맞춤 | brief-label: `a long name is divided between its words`, `the font is as large as the width allows` |

### 설정과 계산

| ID | 입력 / 동작 | 기대 결과 | Automated Test |
|---|---|---|---|
| TC-20 | 예제 Chip의 기본 설정 | 168 MHz | core: `default tree: 168 MHz` |
| TC-21 | 한도 초과, 잘못된 값 | Node별 오류 | core: `limits and invalid values` |
| TC-22 | 설정 → Register → 설정 | 처음과 같음 | core: `registers: encode, decode, round trip` |
| TC-23 | Library 없이 Evaluate | Built-in Model로 계산하고 알림 | backend: `without the driver the built-in model is used` |
| TC-24 | 생성된 Chip과 Library 대조 | Node와 입력이 같음 | driver: `<chip>: the generated chip matches its library` |
| TC-25 | 다른 설정을 거친 뒤 다시 Evaluate | 결과가 같음 | driver: `<chip>: the result does not depend on earlier settings` |
| TC-26 | Library가 아는 한도의 경계 | Library가 받아들이는 값과 같음 | driver: `<chip>: known clock limits are the rates the library takes` |
| TC-27 | MHz 칸에 Hz로 입력 | 오류 하나와 제안 값 | driver: `<chip>: a rate entered in the wrong unit is one error with a correction` |
| TC-28 | 앞쪽 Node의 오류로 여러 Node가 멈춤 | 원인과 멈춘 Clock을 구분 | stopped: `the clocks behind an error, without the ones that are switched off` |
| TC-29 | PLL Ratio 읽기, 바꾸기 | 주파수가 Ratio와 맞음 | driver: `<chip>: the ratio of a PLL can be read and changed` |
| TC-30 | Spread Spectrum 설정 | 저장되고 Register에 들어감 | driver: `<chip>: spread spectrum is stored and written to the registers` |
| TC-31 | Library가 주는 PLL Formula | Formula의 값 = Simulator의 주파수 | rate-formula: `<chip>: the formulas give the rates of the simulator` |
| TC-32 | 꺼진 PLL에 주파수나 Ratio 입력 | PLL이 켜짐 | driver: `<chip>: a rate turns a PLL on`, `<chip>: a PLL that is off can be turned on by its ratio` |
| TC-33 | gate에 주파수 입력 | 주파수를 정하는 앞쪽 Clock에 설정 | driver: `the rate of a gate is set at the clock that decides it` |
| TC-34 | 범위 밖의 주파수 | 무엇이 틀렸고 얼마가 가능한지 설명 | problems: `a rate outside the range: what is wrong and what is possible`, `Hz or kHz entered for MHz: the rate that was meant` |
| TC-35 | 함께 바뀌는 Clock | 목표로 가는 경로를 뺀 나머지 Clock | affected: `other running clocks that change, without the way to the target` |

### Solve

| ID | 입력 / 동작 | 기대 결과 | Automated Test |
|---|---|---|---|
| TC-40 | 이미 목표를 만족 | 변경 없는 해가 먼저 | solver: `the current setting wins with no changes` |
| TC-41 | 목표 여러 개, 고정 Node, 한도 | 모두 지킴 | solver: `alternatives and several targets`, `limits, pinned nodes, source selection` |
| TC-42 | 정확히 만들 수 없는 목표 | 가까운 해, 또는 해 없음 | solver: `closest and impossible answers` |
| TC-43 | PLL을 바꾸지 않고도 가능 | PLL을 건드리지 않음 | solver: `PLLs are changed only if nothing else gives the exact rate` |
| TC-44 | 잘못된 Request | 거부 | solver: `bad requests` |
| TC-45 | 최악 조건 | 3초 안에 끝남 | solver: `worst case stays interactive` |
| TC-46 | 실제 Library의 PLL | 다른 주파수로 바꾸는 해 | driver: `Solve sets a PLL of an installed library to another rate` |

### 보관과 비교

| ID | 입력 / 동작 | 기대 결과 | Automated Test |
|---|---|---|---|
| TC-50 | Project 저장, 열기, 삭제, Autosave | 값이 그대로 돌아옴 | backend: `projects and autosave` |
| TC-51 | 파일로 내보내고 읽기 | 같은 설정 | backend: `a project file for someone else` |
| TC-52 | 옛 `state_version`의 파일 | Project는 값 유지, Session은 기본값 | backend: `settings of an older version: a project keeps its values, a session does not` |
| TC-53 | Layout 저장, 옛 JSON Layout | XML로 저장, JSON도 읽음 | backend: `layouts are stored as XML; the old JSON file is still read` |
| TC-54 | 위험한 이름, 잘못된 본문 | 거부 | backend: `bad names and requests` |
| TC-55 | 두 설정 비교 | 다른 설정과 Clock만 | compare: `settings and clocks that differ`, `equal settings have no difference` |
| TC-56 | 차이 일부 가져오기 | 고른 것만, PLL은 Ratio와 함께 | compare: `taking settings over: a PLL with its ratio, and nothing else` |
| TC-57 | Clock 표와 CSV | Clock마다 한 줄, 필요한 곳만 따옴표 | clock-list: `one row per clock with its settings, rates, limits and errors`, csv: `cells are quoted only where they have to be` |
| TC-58 | 창 위치 저장, 화면이 사라짐 | 복원 / 보이는 곳에 열림 | window-state: `the window opens where it was`, `a screen that is gone: the size stays, the system chooses the place` |
| TC-59 | Preset 목록과 병합 | 파일을 합치고 기본 Preset을 정함 | sim-defaults: `a preset merges its json files; one preset is the default`, backend: `presets are listed, but need the simulator` |

### Register

| ID | 입력 / 동작 | 기대 결과 | Automated Test |
|---|---|---|---|
| TC-60 | 쓰기 순서를 Reset 상태에 Replay | 목표 Clock의 주파수가 나옴 | register-sequence: `<chip>: a replayed sequence gives the clock` |
| TC-61 | 여러 Clock이 쓰는 Register | 자기 Bit만 바꿈 | register-sequence: `<chip>: clocks that share a register change only their own bits` |
| TC-62 | 설정 A에서 B로 가는 순서 Replay | 모든 Clock이 B와 같음 | register-sequence: `<chip>: a change sequence leads from one configuration to another` |
| TC-63 | 변경 순서 규칙 | 끄기 먼저, 켜기 나중. 빨라지는 PLL은 Divider 먼저 | change-order: `off first, on last`, `a faster PLL: the divider first; a slower one: the divider last` |
| TC-64 | 출력 형식 | Tool별 문법 | register-sequence: `formats` |
| TC-65 | 내보낸 Register 값을 다시 읽음 | 같은 설정 | driver: `<chip>: settings survive an export to memory and the import` |
| TC-66 | Log, Dump, Intel HEX, Binary | 같은 [주소, 값] | memory-text: `every text format can be read again`, `rows of dumps`, `binary files` |
| TC-67 | 깨진 HEX, 알 수 없는 줄 | 알리고 나머지는 읽음 | memory-text: `Intel HEX: checksums, and words that are not complete`, `other lines are skipped, unclear ones are reported` |
| TC-68 | Library Load 실패 | 앱이 죽지 않고 이유를 알림 | driver: `loading problems are reported, not fatal` |

TC-62의 Replay 방법이다. TC-60도 같은 방식이다.

![순서 Replay](svg/test-replay.svg)

## 4. Test Case: GUI

파일은 `src/gui/<name>.test.ts`이다.

| ID | 동작 | 기대 결과 | Automated Test |
|---|---|---|---|
| TC-70 | 모든 Sheet를 연다 | 오류 없이 그려지고 Summary에 주파수 | diagram: `every sheet opens, the summary shows the rates`, libraries: `<chip>: every sheet opens without an error` |
| TC-71 | 값을 입력하고 Undo | 주파수가 바뀌고 되돌아감 | diagram: `a value typed into a node changes the rates, undo takes it back` |
| TC-72 | 한도를 넘긴 뒤 오류 Click | 해당 Node로 이동 | diagram: `a limit that is exceeded is an error that leads to its node` |
| TC-73 | 축소 | 이름과 주파수만 표시 | diagram: `zoomed out, a node shows only its name and rate` |
| TC-74 | 방향키, Enter, Esc | 이동, 편집, 복귀 | diagram: `keyboard: arrows, Enter and Escape` |
| TC-75 | 다른 Sheet의 Node 찾기 | 그 Sheet가 열림 | diagram: `find goes to a node of another sheet` |
| TC-76 | Detail Panel에서 주파수 설정 | 꺼진 gate에서도 설정됨 | diagram: `set a rate in the panel, also at a gate that is off` |
| TC-77 | Clock 고정, 다시 시작 | 계속 보이고, 다음 실행에도 남음 | diagram: `a pinned clock stays in view and follows the settings`, `pinned clocks are kept for the next start, and can be unpinned` |
| TC-78 | Tree Filter | 맞는 Clock만 | diagram: `the tree has its own filter` |
| TC-79 | Solve 후 적용 | 설정과 주파수가 바뀜 | dialogs: `solve and apply` |
| TC-80 | 불가능한 목표 | 가까운 해 표시 | dialogs: `a rate that is not possible: the closest one` |
| TC-81 | Dialog에서 Tab, 닫기 | Focus가 안에 머물고, 닫으면 돌아감 | dialogs: `Tab stays in a dialog, closing it goes back` |
| TC-82 | 저장, 변경, 비교, 하나만 되돌림 | 고른 설정만 돌아감 | dialogs: `save, change, compare and take one setting back` |
| TC-83 | 수정한 채로 다른 Project 열기 | 버릴지 물음 | dialogs: `changes that are not saved are not thrown away silently` |
| TC-84 | 파일로 저장하고 열기 | 같은 설정 | dialogs: `settings go to a file and come back from it` |
| TC-85 | Library 없이 Memory 기능 | 안 되는 이유 표시 | dialogs: `without a library, memory images say why they do not work` |
| TC-86 | 종료 후 다시 실행 | 설정과 창이 그대로 | dialogs: `the last session and the window come back` |
| TC-87 | 비교에서 쓰기 순서로 | 순서를 보고 돌아옴 | libraries: `<chip>: compare leads to a register sequence and back` |
| TC-88 | Register 값을 내보내고 다시 읽음 | 같은 설정 | libraries: `<chip>: exported memory can be loaded again` |
| TC-89 | 꺼진 PLL에 주파수 입력 | 꺼짐을 표시, 입력하면 켜짐 | libraries: `<chip>: a PLL that is off says so, and a rate turns it on` |
| TC-90 | gate의 주파수 설정 후 되돌림 | 처음과 같음 | libraries: `<chip>: the rate of a gate can be set and taken back` |
| TC-91 | 창 폭 변경, 긴 이름, 오류 | Toolbar가 한 줄, 넘치면 Menu로 | toolbar: `one line in every width, with a long name and an error too`, `what does not fit is in the menu` |
| TC-92 | 메시지 표시 | 화면이 밀리지 않음 | toolbar: `a message does not move the page` |

## 5. Manual Test

Automated Test가 없는 항목이다. 배포 전이나 관련 코드를 고쳤을 때 확인한다.

| ID | 순서 | 기대 결과 |
|---|---|---|
| MT-01 | `npm run chipgen -- <chip>` 후 `git diff chips/` | 의도한 차이만 있음 |
| MT-02 | `npm run package` 후 만든 Package를 설치하고 실행 | Chip 목록과 Diagram이 보임 |
| MT-03 | **Edit layout** → Node Drag → **Save layout** → 다시 시작 | 옮긴 위치가 유지됨 |
| MT-04 | Layout을 바꾸고 저장하지 않은 채 창 닫기 | 저장하지 않고 닫을지 물음. Cancel이면 창이 남음 |
| MT-05 | **Tree**에서 Clock을 다른 Clock 위로 Drag | 입력이 바뀜 |

## 6. Traceability Matrix

| 요구사항 | 설계 | Test |
|---|---|---|
| FR-01 Chip 선택과 검증 | [상세 3.1](detailed-design.md#31-chip-정의-읽기) | TC-01~05, 24, 70 |
| FR-02 Preset | [상세 8](detailed-design.md#8-chip-정의-생성-chipgen) | TC-59 |
| FR-03 Diagram | [상세 7](detailed-design.md#7-화면-l5) | TC-06, 07, 10, 14, 70, 73 |
| FR-04 Tree | 상세 7 | TC-11, 78, MT-05 |
| FR-05 찾기, Keyboard, 고정 | 상세 7 | TC-12, 13, 74, 75, 77 |
| FR-06 설정 변경, Undo | [상세 7.1](detailed-design.md#71-값을-바꾸면) | TC-71, 74 |
| FR-07 주파수 계산 | [상세 4.1~4.3](detailed-design.md#41-engine-선택) | TC-20, 23, 25, 68 |
| FR-08 오류와 note | [상세 4.2](detailed-design.md#42-evaluate) | TC-21, 26, 27, 28, 34, 72 |
| FR-09 Register 보기, 편집 | [상세 2.2](detailed-design.md#22-결과) | TC-22 |
| FR-10 PLL Ratio, SSC | [상세 4](detailed-design.md#4-driver-access-l1-l2) | TC-29~31 |
| FR-11 주파수 직접 설정 | [상세 4.4](detailed-design.md#44-node-주파수-설정) | TC-32, 33, 35, 76, 89, 90 |
| FR-12 Solve | [상세 5](detailed-design.md#5-solver-l2) | TC-40~46, 79, 80 |
| FR-13 Project | [상세 3.2](detailed-design.md#32-project-상태) | TC-50, 51, 52, 84 |
| FR-14 Autosave | [상세 3.3](detailed-design.md#33-창을-닫을-때) | TC-50, 52, 58, 86 |
| FR-15 버리기 전 확인 | 상세 3.2 | TC-83, MT-04 |
| FR-16 비교 | [상세 6.2](detailed-design.md#62-설정-변경-순서) | TC-55, 56, 82 |
| FR-17 Layout 편집 | 상세 3.2 | TC-53, MT-03 |
| FR-18 CSV | [상세 2.2](detailed-design.md#22-결과) | TC-57 |
| FR-19 쓰기 순서 | [상세 6.1](detailed-design.md#61-clock-하나의-쓰기-순서) | TC-60, 61, 64 |
| FR-20 변경 순서 | 상세 6.2 | TC-62, 63, 87 |
| FR-21 Dump 읽기 | [상세 6.3](detailed-design.md#63-register-dump-읽기) | TC-65~67, 85, 88 |
| FR-22 Register 값 내보내기 | 상세 6.3 | TC-65, 88 |
| FR-23 chipgen | 상세 8 | TC-07, 08, 24, MT-01 |
| FR-24 Package | [아키텍처 6](software-architecture.md#6-build와-배포) | MT-02, Package로 T3 |
| NFR-01 응답성 | [아키텍처 5.2](software-architecture.md#52-request-한-번) | TC-45 |
| NFR-02 안정성 | [아키텍처 5.3](software-architecture.md#53-worker가-죽었을-때) | Code Review |
| NFR-03 Data 보존 | 상세 3.3 | Code Review |
| NFR-04 보안 | [아키텍처 8](software-architecture.md#8-보안-경계) | TC-04, 54 |
| NFR-05 이식성 | [아키텍처 4](software-architecture.md#4-deployment) | 환경마다 전체 Test |
| NFR-06 확장성 | [아키텍처 2](software-architecture.md#2-layer-구조) | TC-08, 09 |
| NFR-07 호환성 | [API 7](clk-sim-api.md#7-호환성) | TC-52, 53 |
| NFR-08 재현성 | 상세 4.3 | TC-25 |
| NFR-09 사용성 | 상세 7 | TC-81, 91, 92 |

## 7. 알려진 문제

| 문제 | 피하는 방법 |
|---|---|
| Windows에서 현재 Directory의 Drive 글자가 소문자(`c:\…`)이면 화면이 `failed to load: forbidden`만 보이고 GUI Test가 모두 실패한다. `src/main/main.ts`의 `fromOurPage`가 URL을 글자 그대로 비교하기 때문이다 | `cd C:\…`처럼 대문자로 이동한 뒤 실행 |
