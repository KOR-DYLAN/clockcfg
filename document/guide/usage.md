# 사용법

## 기본 순서

1. 왼쪽 위에서 **Chip**과 **Preset**을 고른다.
2. Diagram에서 Node의 값을 바꾼다. 주파수는 바로 다시 계산된다.
3. 빨간 Node와 오류 목록을 보고 고친다.
4. **Save**로 저장한다. 저장하지 않아도 마지막 상태는 다음 실행 때 이어진다.

## 하려는 일별

| 하려는 일 | 방법 |
|---|---|
| Clock Source 바꾸기 | mux Node의 입력 줄 Click. **Tree**에서는 다른 Clock 위로 Drag |
| Divider Ratio, PLL 주파수 바꾸기 | Node의 값 입력 |
| Clock 켜기, 끄기 | gate Switch Click |
| PLL Ratio, Register Bit 보기와 편집 | Node Click → 오른쪽 Detail Panel |
| 원하는 주파수가 나오는 설정 찾기 | **Solve**에 목표 입력 (예: SYSCLK 168 MHz, USB 48 MHz) |
| Clock을 표로 보기, CSV로 저장 | **Tree** |
| 특정 Clock의 주파수를 계속 보기 | Clock 고정(Pin) → Summary 맨 위에 표시 |
| Board의 Register Dump 읽기 | **Load memory** |
| 현재 설정을 Register 값으로 | **Export memory** |
| 두 설정 비교, 일부만 가져오기 | **Compare** (Project, Preset, Dump) |
| Board에 쓸 Register 순서 뽑기 | **Register sequence** (C, U-Boot, TRACE32, devmem, OpenOCD 등) |
| 한 설정에서 다른 설정으로 가는 쓰기 순서 | **Compare**의 Register sequence |
| 다른 사람에게 설정 주기 | **Save as → Export file**, 받는 쪽은 **Open → Open file** |
| Node Layout 바꾸기 | **Edit layout** → Drag → **Save layout** |

## Shortcut

| Key | 동작 |
|---|---|
| Ctrl + F | Node 찾기 (모든 Sheet) |
| Ctrl + S | 저장 |
| Ctrl + Z / Ctrl + Y | 설정 Undo / Redo |
| 방향키, Enter, Esc | Node 이동, 값 변경(gate는 켜고 끄기), 돌아가기 |
| Space + Drag, 가운데 Button Drag | 화면 이동 |
| Ctrl + Wheel, Ctrl + `+` / `-` / `0` | 확대, 축소, 100% |

## 화면 읽는 법

- **Sheet(Tab)**: 큰 Chip을 나눈 단위다. 빨간 점은 그 Sheet에 오류가 있다는 뜻이다.
- **Label**(`HSE 8 MHz`): 여러 곳에서 쓰는 Clock은 선 대신 Label로 가리킨다. 다른 Sheet의 Clock도 이렇게 보이고, Click하면 그 Node로 간다.
- **붙어 있는 상자**: Chip의 Clock 하나(mux + Divider + gate)이다.
- **note**: Simulator가 설정한 값과 다른 값을 썼다는 안내다(반올림, 거부).
- **`Not complete`**: Dump나 Register 순서에 담지 못한 설정이 있다는 안내다. Board에 쓰기 전에 확인한다.

Register 순서는 Simulator에서 만든 것이다. Board에 쓰기 전에 [한계](../driver-api.md#register-설정-순서)를 읽어 본다.
