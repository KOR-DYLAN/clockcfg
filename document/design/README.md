# 설계 문서

clockcfg와 clk_sim Library의 요구사항, 설계, Test를 UML Diagram 중심으로 정리한 문서다. 실제 구현을 기준으로 썼다(Version 0.3.7).

| 문서 | 답하는 질문 | 주요 Diagram |
|---|---|---|
| [요구사항 명세서](requirements.md) | 무엇을 해야 하는가 | Use Case, Activity, Domain Class |
| [아키텍처 설계서](software-architecture.md) | 어떤 Layer와 부품으로 나누는가 | Layer(Component), Deployment, Sequence |
| [상세 설계서](detailed-design.md) | 각 부품은 어떻게 동작하는가 | Class, Sequence, Activity, State |
| [기능 테스트 명세서](functional-test.md) | 제대로 되는지 어떻게 확인하는가 | Test 구성, 절차, Traceability Matrix |
| [clk_sim API 명세서](clk-sim-api.md) | `clk_sim.h`를 어떻게 부르고 구현하는가 | Class, Sequence, State |

따라 하는 방법은 [가이드](../../README.md#가이드-따라-하기)에, 세부 규칙은 [구현 문서](../../README.md#구현-동작-원리)에 있다.

## 번호

| 앞 글자 | 뜻 | 정의한 곳 |
|---|---|---|
| UC | Use Case | 요구사항 명세서 |
| FR / NFR | 기능 / 비기능 요구사항 | 요구사항 명세서 |
| TC | Test Case | 기능 테스트 명세서 |

## Layer의 색

앱의 구조와 동작을 그린 Diagram에서 같은 색은 같은 Layer다. Activity, Library 안쪽(C1~C4), Test Diagram의 색은 단계나 종류만 구분한다.

| 색 | Layer | 코드 |
|---|---|---|
| 파랑 | L5 Renderer | `src/renderer/` |
| 보라 | L4 Host | `src/main/` |
| 초록 | L3 Request Handler | `src/lib/backend.ts` |
| 연두 | L2 Domain | `src/lib/`의 driver, solver 등 |
| 노랑 | L1 Access | `src/lib/`의 driver-session, chip-loader 등 |
| 회색 | L0 Core | `src/lib/clock-model.ts`, `src/shared/` |
| 주황 | N1 Native | `native/` |
| 분홍 | N0 Chip Library | clock_simulator |

## 표기

UML 2 표기를 따르며, 다음만 덧붙였다.

- 기술 용어는 번역하지 않고 영문으로 쓴다. 예: Clock, Register, Divider, Layer, Request
- `«module»`: Class가 아닌 TypeScript 파일. `+`는 export하는 함수, `-`는 파일 안에서만 쓰는 함수다.
- `[0..1]`은 없을 수 있는 Attribute, `[0..*]`는 Array다.
- Class Diagram에는 이해에 필요한 Attribute만 넣었다. 전체는 Source에 있다.

## Diagram 고치기

원본은 [uml/](uml/)의 PlantUML 파일이고, 문서에는 [svg/](svg/)의 그림이 들어간다. `.puml`을 고친 뒤 그림을 다시 만들어, 선과 글자가 겹치지 않는지 눈으로 확인하고 함께 Commit한다.

1. Java와 [PlantUML](https://plantuml.com/download)의 `plantuml.jar`를 준비한다. Graphviz는 필요 없다.
2. 그림을 만든다.

   ```sh
   cd document/design/uml
   java -jar plantuml.jar -charset UTF-8 -tsvg -nometadata -o ../svg *.puml
   ```

색과 글꼴은 [uml/style.iuml](uml/style.iuml)에 있다. 글꼴은 맑은 고딕이며, 없는 PC에서 만들면 글자 폭이 달라질 수 있다.
