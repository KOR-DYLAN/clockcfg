# clk_sim API 명세서

`clk_sim.h`는 Chip의 Clock Driver를 PC에서 부르기 위한 C Interface다. 이 문서는 Library를 **부르는 사람**과 새 Chip의 Library를 **만드는 사람**을 위한 것이다.

| 항목 | 값 |
|---|---|
| Header | [`prebuilt/include/clk_sim.h`](../../prebuilt/include/clk_sim.h) (C99, Dependency 없음) |
| 구현 | clock_simulator Repository의 `clk_sim/clk_sim.c` |
| ABI Version | `CLK_SIM_ABI_VERSION` = 2 |
| 파일 | Windows `clk_sim_<chip>.dll`, Linux `libclk_sim_<chip>.so` |
| Entry Point | `const clk_sim_api_t *clk_sim_<chip>_get_api(void)` |

## 1. 구조

![경계](svg/api-component.svg)

Chip마다 Library가 따로 있지만 Header는 하나이고, Library 밖에서 보이는 Symbol은 Entry Point뿐이다. Header에는 Chip에 대한 내용이 없다. Node의 종류, PLL의 Parameter, 오류의 뜻을 모두 Library에 물어본다. 그래서 Chip이나 PLL의 종류가 늘어도 Header는 바뀌지 않는다.

Library 안쪽의 Layer는 [아키텍처 설계서](software-architecture.md#23-chip-library의-layer)에 있다.

### Type

![Type](svg/api-class.svg)

## 2. Lifecycle과 상태

![상태](svg/api-state.svg)

![Load](svg/api-seq-load.svg)

- Library의 상태는 **Process에 하나**다. 두 번 Load해도 같은 상태를 쓴다.
- `caps`와 `get_rate_formula()`는 `init()` 뒤에만 쓸 수 있다.
- `init()`을 다시 불러도 Register는 그대로다. 처음으로 돌리려면 `reset()`을 부른다.

### Thread

함수 하나하나는 Library가 Lock으로 보호한다. 하지만 "설정 → 읽기"처럼 여러 함수가 이어져야 하면 **부르는 쪽이 전체를 Lock으로 보호해야** 한다. Log Callback은 Lock을 잡은 상태에서 불리므로 그 안에서 API를 부르지 않는다.

## 3. Node

Node는 `0`부터 `get_num_nodes() - 1`까지의 번호다. 번호는 Library Version에 따라 바뀔 수 있으므로 저장할 때는 이름을 쓴다.

![Tree 읽기](svg/api-seq-discover.svg)

Node가 무엇인지는 `caps`와 `num_parents`로 판단한다.

![Node 판단](svg/api-act-node.svg)

| `caps` | 뜻 | 쓰는 함수 |
|---|---|---|
| `CLK_SIM_CAP_RATE` (1) | 주파수를 스스로 만듦. PLL, External Clock | `set_rate`, `get_rate_range` |
| `CLK_SIM_CAP_PARENT` (2) | 입력을 고름 | `set_parent`, `mux_*_value` |
| `CLK_SIM_CAP_DIV` (4) | **Register 값 + 1**로 나눔 | `div_*_value` |
| `CLK_SIM_CAP_ENABLE` (8) | 끌 수 있음 | `set_enable` |

`caps`가 0이면 입력이 없을 때는 Fixed Source, 있을 때는 그대로 통과시키는 Node다. `is_reserved`가 1인 Node는 쓰지 않는다.

## 4. 함수

모든 `int32_t` 함수는 [Status Code](#5-status-code)를 돌려준다. 실패하면 Output Argument의 값은 의미가 없다. Output Argument가 `NULL`이면 `INVAL`, Node 번호가 틀리면 `NODE`다. **＋** 표시는 나중에 추가된 함수로, 부르기 전에 [확인](#7-호환성)해야 한다.

### Lifecycle

| 함수 | 동작 |
|---|---|
| `init()` | Driver 초기화. 처음에는 `caps`를 알아내고 Power-on 상태로 만듦 |
| `reset()` ＋ | Register, Driver, External Clock을 Power-on 상태로 |
| `deinit()` | 지금 구현에서는 하는 일이 없음 |
| `get_version(out)` | Library의 번호와 Version |

### Tree

| 함수 | 동작 |
|---|---|
| `get_num_nodes(out_count)` | Node 수 |
| `get_node_info(node, out_info)` | 이름, `caps`, Block, 입력 수 |
| `find_node(name, out_id)` | 이름으로 찾기. 없으면 `NODE` |

### 주파수 (Hz)

| 함수 | 동작 |
|---|---|
| `determine_rate(node, flags, req)` | 실제로 가능한 주파수를 계산. Register를 쓰지 않음. `req`에 결과와 고를 입력을 채움 |
| `set_rate(node, rate, flags)` | 주파수 설정. Clock을 켜지는 않음 |
| `get_rate(node, out_rate)` | 현재 주파수 |
| `parent_to_rate_flags(node, parent, out_flags)` | 입력을 고정하는 `flags` 값을 얻음 |
| `get_rate_range(node, out_min, out_max)` | PLL이 낼 수 있는 범위. 모르는 쪽은 0 |

`flags`는 `CLK_SIM_RATE_F_AUTO`(입력을 Driver가 고름) 또는 `CLK_SIM_RATE_F_SRC(n)`(입력 고정)이다.

![주파수 범위](svg/api-act-rate-range.svg)

### 입력과 켜기

| 함수 | 동작 |
|---|---|
| `set_parent(node, parent)` | 입력 선택. 쓸 수 없거나 꺼진 입력이면 `PARENT` |
| `get_parent(node, out_parent)` | 현재 입력 |
| `get_possible_parents(node, ids, capacity, out_count)` | 고를 수 있는 입력, 최대 64개. `capacity`가 모자라면 `RANGE` |
| `set_enable(node, enable)` | 켜기(1), 끄기(0) |
| `get_enable(node, out_enable)` | 켜져 있는가 |
| `mux_set_value` / `mux_get_value` | 입력 선택 Register의 값 |
| `div_set_value` / `div_get_value` | Divider Register의 값 (Divider Ratio − 1) |

![설정](svg/api-seq-configure.svg)

### Parameter (PLL)

Parameter의 이름과 수는 PLL마다 다르다. 하나씩은 의미가 없을 수 있어서 **전부 한 번에** 읽고 쓴다.

| 함수 | 동작 |
|---|---|
| `get_num_params(node, out_count)` | 개수. PLL이 아니면 0 |
| `get_param_info(node, index, out_info)` | 이름과 종류(`RATIO`, `SPREAD`). 번호가 넘치면 `RANGE` |
| `get_param_range(node, index, out_min, out_max)` ＋ | Field 하나의 범위. 조합이 가능한지는 `set_params`가 판단 |
| `get_params(node, values, count)` | 현재 값. `count`가 개수와 다르면 `INVAL`, PLL이 아니면 `NODE` |
| `set_params(node, values, count)` | 쓰기. 위와 같고, 범위를 벗어난 값은 `RANGE` |
| `get_spread(node, on, freq, depth)` ＋ | Spread Spectrum: Modulation 주파수(Hz), Depth(ppm). 지원하지 않으면 `NODE` |
| `set_spread(node, freq, depth)` ＋ | 가장 가까운 값으로 씀. `freq` 0은 30 kHz. 켜짐/꺼짐은 유지 |
| `get_rate_formula(node)` ＋ | 주파수 Formula. 예: `fin * m / (p * 2^s)`. 모르면 `NULL` |

![Parameter](svg/api-seq-params.svg)

### Register

Block 하나는 연속된 Register 영역이고, **MMIO path**는 Bus Master에 따라 주소가 다른 Chip에서 Address Map을 고르는 번호다.

| 함수 | 동작 |
|---|---|
| `get_sfr_block_info(block, out_info)` | Block의 이름. 없으면 `RANGE` |
| `get_mmio_path_info(path, out_info)` | Address Map의 이름. 없으면 `RANGE` |
| `get_sfr_size(block, out_size)` | Block의 크기(Byte) |
| `get_sfr_base(block, path, out_base)` ＋ | Block의 시작 주소 |
| `read_sfr(block, offset, out_value)` ＋ | 32-bit 읽기. `offset`이 4의 배수가 아니면 `INVAL`, Block 밖이면 `RANGE` |
| `write_sfr(block, offset, value)` | 32-bit 쓰기. Block 밖이면 `RANGE`. 4의 배수인지는 검사하지 않음 |
| `load_sfr_image(block, data, size)` | Block 전체를 한 번에 씀. `size` 뒤는 0으로 채움. Block보다 크면 `RANGE`, 단순한 저장 영역이 아닌 Block은 `NOTSUP` |
| `dump_node_regs(node, path, writes, capacity, out_count)` | Node와 그 입력들의 상태를 만드는 쓰기 목록, 입력 쪽부터. 최대 64개, 모자라면 `RANGE` |
| `format_reg_detail(write, buf, size)` | 쓰기 하나를 Bit Field 문장으로 |
| `get_settle_time(node, out_us)` | 쓴 뒤 안정될 때까지의 시간(us) |

`get_settle_time`: PLL이 아니면 1 us, PLL은 현재 Reference Clock으로 계산한 lock 시간이다. 알 수 없으면 1000 us이다.

![Register](svg/api-seq-registers.svg)

### Helper 함수

| 함수 | 동작 |
|---|---|
| `setup_clock(node, rate, out_source)` | Node가 그 주파수가 되도록 입력과 PLL까지 설정. `out_source`는 필수 |
| `setup_source_then_leaf(source, source_rate, leaf, leaf_rate)` | PLL을 설정하고 Node를 거기에 연결 |
| `status_string(status)` | Status Code의 설명. 항상 String을 돌려줌 |
| `set_log_callback(cb, user)` | Driver Log를 받음. `NULL`이면 끔 |
| `show_clock_summary(name, block)` | Clock 표를 Log로 출력 |

clockcfg는 이 중 `status_string`만 쓴다. `load_sfr_image`도 쓰지 않는다.

## 5. Status Code

위 7개는 Header에 있고, 나머지는 지금 구현이 더한 것이다. 부르는 쪽은 모르는 음수 값도 오류로 다루고 `status_string()`으로 설명을 얻는다.

| 값 | 이름 | `status_string()` | Driver errno |
|---|---|---|---|
| 0 | `CLK_SIM_OK` | OK | 0 |
| −1 | `CLK_SIM_ERR` | refused by the driver | EPERM, 그 밖 |
| −2 | `CLK_SIM_INVAL` | invalid argument | EINVAL |
| −3 | `CLK_SIM_RANGE` | value out of range | ERANGE |
| −4 | `CLK_SIM_NODE` | the node does not have this setting | ENOENT |
| −5 | `CLK_SIM_PARENT` | the input cannot be used, or is not running | ENODEV |
| −14 | `CLK_SIM_NOTSUP` | not supported | EOPNOTSUPP |
| −6 | | no setting gives this rate | ESRCH |
| −7 | | register access failed | ENXIO |
| −8 | | timed out | EBUSY |
| −9 | | a field or the reference clock of the PLL is out of range | EDOM |
| −10 | | the PLL cannot run at this rate | EOVERFLOW |
| −11 | | the PLL cannot make this spread spectrum modulation | EPROTO |
| −12 | | the PLL does not lock | ETIMEDOUT |
| −13 | | the clock has no valid rate | ENODATA |
| −15 | | a register did not keep its value | EIO |

## 6. 예제

Clock 하나를 켜고 주파수와 Register 쓰기 순서를 출력한다.

```c
#include "clk_sim.h"
#include <stdio.h>

#ifdef _WIN32
#include <windows.h>
#define OPEN(file)         ((void *)LoadLibraryA(file))
#define SYMBOL(lib, name)  ((void *)GetProcAddress((HMODULE)(lib), name))
#else
#include <dlfcn.h>
#define OPEN(file)         dlopen(file, RTLD_NOW)
#define SYMBOL(lib, name)  dlsym(lib, name)
#endif

/* 뒤에 추가된 함수가 이 Library에 있는가 */
#define HAS(api, fn) \
    ((api)->struct_size >= offsetof(clk_sim_api_t, fn) + sizeof((api)->fn) && (api)->fn)

/* example <Library 파일> <Entry Point> <Clock> */
int main(int argc, char **argv)
{
    clk_sim_get_api_fn_t get_api;
    const clk_sim_api_t *api;
    clk_sim_node_info_t info;
    clk_sim_reg_write_t writes[64];
    uint32_t node, count, us, i;
    int32_t status;
    int64_t hz = 0;
    char detail[256];
    void *lib;

    if (argc != 4 || !(lib = OPEN(argv[1])) ||
        !(get_api = (clk_sim_get_api_fn_t)SYMBOL(lib, argv[2]))) {
        return 1;
    }
    api = get_api();
    if (!api || api->abi_version != CLK_SIM_ABI_VERSION) {
        return 1;
    }
    api->init();
    if (HAS(api, reset)) {
        api->reset();
    }

    status = api->find_node(argv[3], &node);
    if (status == CLK_SIM_OK) {
        status = api->get_node_info(node, &info);
    }
    if (status == CLK_SIM_OK && (info.caps & CLK_SIM_CAP_ENABLE)) {
        status = api->set_enable(node, 1);
    }
    if (status == CLK_SIM_OK) {
        status = api->get_rate(node, &hz);
    }
    if (status == CLK_SIM_OK) {
        status = api->dump_node_regs(node, 0, writes, 64, &count);
    }
    if (status != CLK_SIM_OK) {
        fprintf(stderr, "%s: %s\n", argv[3], api->status_string(status));
        return 1;
    }

    printf("%s: %lld Hz\n", info.name, (long long)hz);
    for (i = 0; i < count; i++) {
        detail[0] = '\0';
        api->format_reg_detail(&writes[i], detail, sizeof(detail));
        api->get_settle_time(writes[i].node_id, &us);
        printf("[0x%08x] = 0x%08x  %s, %u us  %s\n", (unsigned)writes[i].phys_addr,
               (unsigned)writes[i].value, writes[i].reg_name, (unsigned)us, detail);
    }
    return 0;
}
```

Linux:

```sh
gcc -std=c99 -Iprebuilt/include example.c -ldl -o example
./example prebuilt/lib/linux-x64/libclk_sim_sama7g5.so clk_sim_sama7g5_get_api mck1
```

Windows(clang):

```sh
clang -std=c99 -Iprebuilt/include example.c -o example.exe
./example.exe prebuilt/lib/win32-x64/clk_sim_sama7g5.dll clk_sim_sama7g5_get_api mck1
```

출력:

```
mck1: 32000 Hz
[0xe0018030] = 0x00000081  PMC_MCR, 1 us  mck=1 css=0 div=0 enable=0
[0xe0018030] = 0x10000081  PMC_MCR, 1 us  mck=1 css=0 div=0 enable=1
```

프로그램과 Library의 CPU가 같아야 한다. ARM64에서는 `linux-arm64`, `win32-arm64`를 쓴다.

## 7. 호환성

| 바꾸는 쪽 | 규칙 |
|---|---|
| Header | 함수는 `clk_sim_api_t`의 **끝에만** 추가. 기존 struct와 함수의 순서는 바꾸지 않음 |
| Header | 이 규칙을 지키면 `CLK_SIM_ABI_VERSION`은 그대로. 지킬 수 없을 때만 올림 |
| Library | `struct_size`에 Build할 때의 크기를 넣음. 지원하지 않는 함수는 `NULL`이어도 됨 |
| 부르는 쪽 | `abi_version`이 다르면 쓰지 않음 |
| 부르는 쪽 | 함수마다 `struct_size` 안에 있고 `NULL`이 아닌지 확인 (예제의 `HAS`) |

옛 Library에 새 함수가 없으면 clockcfg는 `NOTSUP`으로 다루고 그 기능만 끈다.

## 8. 새 Library를 만들 때

- [ ] Entry Point 이름은 `clk_sim_<chip>_get_api`, 밖에서 보이는 Symbol은 이것 하나
- [ ] `abi_version`, `struct_size`, `chipset_name`을 채움
- [ ] String(`name`, Formula 등)은 Library가 끝까지 가지고 있는 Static String
- [ ] `reset()` 뒤의 상태는 언제나 같음
- [ ] `determine_rate`, `get_*`는 Register를 바꾸지 않음
- [ ] 고유한 오류는 `status_string()`에 설명을 추가

실제 순서는 [새 Chipset 추가](../guide/new-chip.md)에 있다.
