# 프로젝트 구조

## 두 저장소

| 저장소 | 역할 | 언어 |
|---|---|---|
| **clockcfg** (여기) | 화면, 계산 요청, 패키징 | TypeScript, 애드온만 C |
| [clock_simulator](https://github.com/KOR-DYLAN/clock_simulator) | 칩별 클럭 드라이버와 시뮬레이션 라이브러리(clk_sim) | C |

```
clock_simulator ──빌드──► 라이브러리(.so/.dll) ──복사──► clockcfg/prebuilt/lib/
                                                           │ chipgen
                                                           ▼
                                             clockcfg/chips/<칩>/ ──► 화면
```

칩마다 다른 것은 라이브러리와 `chips/`에만 있습니다. `src/`에는 칩 이름이 없습니다.

## clockcfg의 디렉터리

```
clockcfg/
├── src/
│   ├── main/        Electron main, preload, 백엔드 worker
│   ├── lib/         계산, 솔버, 칩 로더, 드라이버 호출, 요청 처리
│   ├── renderer/    화면 로직
│   ├── shared/      양쪽이 함께 쓰는 타입과 함수
│   ├── tools/       chipgen, package
│   ├── test/        테스트 (npm test)
│   └── gui/         화면 테스트 (npm run test:gui)
├── renderer/        index.html, style.css
├── native/          clk_sim을 부르는 Node-API 애드온 (C)
├── scripts/         애드온 빌드 스크립트
├── packaging/       아이콘, 메뉴 항목
├── prebuilt/
│   ├── include/     clk_sim.h (clock_simulator에서 복사)
│   └── lib/         <OS>-<CPU>/ 별 칩 라이브러리 (clock_simulator에서 복사)
├── chips/
│   ├── <칩>/        칩 정의: chipgen이 생성
│   └── defaults/    칩별 프리셋: 직접 작성
└── document/        guide/는 따라 하기, design/은 UML 설계 문서, 나머지는 구현 설명
```

만들어지는 것 (git 제외):

| 경로 | 만드는 명령 |
|---|---|
| `dist/` | `npm run build:ts` |
| `native/build-<OS>-<CPU>/` | `npm run build:addon` |
| `release/` | `npm run package` |
| `projects/`, `layouts/` | 앱에서 저장 |

`chips/`, `prebuilt/lib/`도 `.gitignore`에 있지만 지원 칩의 파일은 `git add -f`로 커밋되어 있습니다. 새 파일도 `-f`가 필요합니다.

## 어디를 고치나

| 바꿀 것 | 위치 |
|---|---|
| 화면 모양, 버튼 | `renderer/`, `src/renderer/` |
| 새 요청 추가 | `src/lib/backend.ts`, `src/renderer/api.ts` ([api.md](../api.md)) |
| 내장 모델의 계산 규칙 | `src/lib/clock-model.ts` ([clock-model.md](../clock-model.md)) |
| 목표 주파수 역산 | `src/lib/solver.ts` ([solver.md](../solver.md)) |
| 라이브러리 호출 순서 | `src/lib/driver*.ts` ([driver-api.md](../driver-api.md)) |
| 레지스터 순서의 출력 표기 | `src/shared/register-format.ts` |
| 생성되는 시트와 배치 | `src/tools/chipgen/` |
| 칩의 기본 설정 | `chips/defaults/<칩>/` 수정 후 `chipgen` |
| 칩의 주파수, 레지스터 동작 | clock_simulator의 드라이버 |
| 패키지 내용 | `src/tools/package.ts` |

## 코드 스타일

- 들여쓰기 space 4칸. `if`, `for`의 본문은 항상 중괄호. 한 줄에 문장 하나.
- 커밋 전에 `npm run format`과 `npm run lint`. C는 `.clang-format`을 따릅니다.
- 특정 칩에만 맞는 테스트는 `src/test/<이름>.local.test.ts`에 둡니다. 실행은 되지만 커밋되지 않습니다.
