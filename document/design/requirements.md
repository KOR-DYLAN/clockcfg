# 요구사항 명세서

## 1. 목적과 범위

clockcfg는 Chip의 Clock Tree를 Diagram으로 보여 주고, 설정을 바꾸면 각 Clock의 주파수와 오류를 바로 계산하는 Desktop 앱이다. 계산은 Board에서 쓰는 것과 같은 Clock Driver를 PC에서 돌려서(clk_sim) 한다.

![System Context](svg/req-context.svg)

| 범위 안 | 범위 밖 |
|---|---|
| Clock 설정, 검증, 비교 | Board에 직접 접속해 쓰기 |
| Register 쓰기 순서와 Register 값 출력 | 초기화 코드 전체 생성 |
| Chip 정의 생성, 설치 파일 만들기 | 전압, Memory Controller 등 Clock 밖의 조건 |

### 용어

| 용어 | 뜻 |
|---|---|
| Node | Clock Tree의 한 요소: Source, mux, Divider, Multiplier, PLL, gate, 출력 |
| 설정(state) | Node별 값의 모음 |
| Engine | 주파수를 계산하는 것. clk_sim Driver 또는 Built-in Model |
| Preset | Chip과 함께 제공되는 기본 설정 |
| note | 오류는 아니지만 알아야 할 것. 예: 설정한 값과 다른 값이 쓰임 |

## 2. 사용자와 Use Case

| Actor | 하는 일 |
|---|---|
| Board·Firmware 개발자 | Clock을 설정하고 결과를 Board에 옮김 |
| Chip 지원 담당자 | 새 Chip을 추가하고 Preset을 만듦 |
| 배포 담당자 | 설치 파일을 만듦 |

![사용자 Use Case](svg/req-usecase-user.svg)

![유지보수 Use Case](svg/req-usecase-maintainer.svg)

### 대표 작업 흐름

![작업 흐름](svg/req-workflow.svg)

## 3. Domain Model

![Domain Model](svg/req-domain.svg)

## 4. 기능 요구사항

우선순위는 **필수**(없으면 쓸 수 없음)와 **권장**이다.

### Chip과 화면

| ID | 요구사항 | UC | 우선순위 |
|---|---|---|---|
| FR-01 | 설치된 Chip의 목록에서 고르면 Chip 정의를 읽고 검증한다. 잘못된 정의는 파일 이름, Node, 원인을 알린다 | UC-01 | 필수 |
| FR-02 | Chip의 Preset을 골라 적용한다 | UC-01, 15 | 권장 |
| FR-03 | Clock Tree를 Sheet별 Diagram으로 보여 준다. 확대·축소하고, 다른 Sheet의 Clock은 Label로 이동한다 | UC-02, 03 | 필수 |
| FR-04 | Clock을 표(Tree)로 보고, 거르고, 접고, 입력을 끌어서 바꾼다 | UC-02, 03 | 권장 |
| FR-05 | 모든 Sheet에서 Node를 찾고, Keyboard로 이동·편집하고, Clock을 고정해 계속 본다 | UC-02, 03 | 권장 |

### 설정과 계산

| ID | 요구사항 | UC | 우선순위 |
|---|---|---|---|
| FR-06 | 입력 선택, Divider Ratio, 주파수, 켜기/끄기를 바꾸고, Undo/Redo한다 | UC-02 | 필수 |
| FR-07 | 설정을 바꾸면 모든 Node의 주파수를 계산한다. Library가 있으면 clk_sim, 없으면 Built-in Model을 쓰고 그 사실을 알린다 | UC-03 | 필수 |
| FR-08 | 한도 초과와 거부된 설정을 Node에 연결된 오류로 보인다. 원인이 되는 오류만 남기고, 단위를 잘못 쓴 것 같으면 값을 제안한다 | UC-03 | 필수 |
| FR-09 | Chip 정의에 Register가 있으면 값을 Bit Field로 보여 주고, Register 값으로 설정을 바꾼다 | UC-02 | 권장 |
| FR-10 | PLL Ratio와 Spread Spectrum을 보고 바꾼다 | UC-06 | 필수 |
| FR-11 | Node에 원하는 주파수를 직접 넣는다. 적용 전에 결과와 함께 바뀌는 Clock을 보인다 | UC-05 | 필수 |
| FR-12 | 목표 주파수 1~8개를 만족하는 설정을 찾는다. PLL은 필요할 때만 바꾸고, 정확한 해가 없으면 가까운 해를 보인다 | UC-04 | 필수 |

### 보관과 비교

| ID | 요구사항 | UC | 우선순위 |
|---|---|---|---|
| FR-13 | 설정을 이름 있는 Project로 저장, 열기, 삭제하고 파일로 주고받는다 | UC-07 | 필수 |
| FR-14 | 마지막 상태를 Autosave하고 다음 실행 때 이어서 연다 | UC-07 | 필수 |
| FR-15 | 저장하지 않은 변경을 버리기 전에 묻는다 | UC-07 | 필수 |
| FR-16 | 현재 설정을 Project, Preset, Dump와 비교하고 일부만 가져온다 | UC-08 | 필수 |
| FR-17 | Node Layout을 편집하고 저장하고 기본값으로 되돌린다 | UC-09 | 권장 |
| FR-18 | Clock 표를 CSV로 저장한다 | UC-03 | 권장 |

### Hardware 연계 (Library 필요)

| ID | 요구사항 | UC | 우선순위 |
|---|---|---|---|
| FR-19 | Clock 하나를 설정하는 Register 쓰기 순서를 여러 Tool의 형식으로 출력한다 | UC-10 | 필수 |
| FR-20 | 한 설정에서 다른 설정으로 가는 쓰기 순서를 만든다. 도중에 Clock이 정격보다 빨라지거나 멈추는 것을 최소로 하고, 피할 수 없으면 알린다 | UC-11 | 필수 |
| FR-21 | Register Dump를 읽어 설정으로 바꾼다. 담기지 않은 것은 `Not complete`로 알린다 | UC-12 | 필수 |
| FR-22 | 현재 설정을 Register 값 파일로 내보낸다 | UC-13 | 필수 |

### Chip 지원과 배포

| ID | 요구사항 | UC | 우선순위 |
|---|---|---|---|
| FR-23 | Library에서 Chip 정의(Node, Sheet, Layout)를 생성한다 | UC-14 | 필수 |
| FR-24 | Windows용 `.zip`, Linux용 `.deb` 설치 파일을 만든다 | UC-16, 17 | 필수 |

## 5. 비기능 요구사항

| ID | 분류 | 요구사항 | 기준 |
|---|---|---|---|
| NFR-01 | 응답성 | 계산 중에도 창이 멈추지 않는다 | 계산은 worker Thread에서. Solve의 최악 조건 Test가 3초 안에 끝남 |
| NFR-02 | 안정성 | 계산 Thread가 죽어도 앱은 계속 쓸 수 있다 | 대기 중인 Request에 500으로 답하고 worker를 다시 만듦 |
| NFR-03 | Data 보존 | 저장 도중 종료되어도 기존 파일이 깨지지 않는다 | 임시 파일에 쓴 뒤 이름을 바꿈 |
| NFR-04 | 보안 | 화면은 파일과 OS에 직접 접근하지 못한다 | sandbox, CSP, Network Port 없음, 이름 검사 `[A-Za-z0-9_-]` 64자 이하 |
| NFR-05 | 이식성 | Windows 10 이상과 Linux, x64와 ARM64에서 동작한다 | [확인한 환경](../guide/build.md#확인한-환경) |
| NFR-06 | 확장성 | Chip을 추가할 때 앱의 코드를 고치지 않는다 | `src/`에 Chip 이름이 없음 |
| NFR-07 | 호환성 | 옛 Library, Project, Layout 파일을 계속 쓴다 | `struct_size` 확인, 모르는 Node 무시, 옛 JSON Layout 읽기 |
| NFR-08 | 재현성 | 결과는 설정에만 달려 있고 이전 조작과 무관하다 | Evaluate마다 Power-on 상태에서 시작 |
| NFR-09 | 사용성 | 좁은 창에서도 Toolbar가 한 줄이고, 메시지가 화면을 밀지 않는다 | 최소 창 800 × 500 |

## 6. 제약과 가정

- Library는 Process마다 Clock Tree 하나를 Global로 가진다. 동시에 두 설정을 계산할 수 없다.
- Register 쓰기 순서는 Board가 정확히 시작 설정에 있다고 가정한다.
- 생성된 Chip 정의에는 Register와 Node 한도가 없다. 한도는 Library가 아는 것만 보인다.
- macOS용 설치 파일은 없다.

각 요구사항을 확인하는 Test는 [Traceability Matrix](functional-test.md#6-traceability-matrix)에 있다.
