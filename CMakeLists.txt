# Chipset drivers only (shared libraries loaded at run time). The application itself is
# TypeScript (Electron); its native bridge is built by node-gyp from native/.
cmake_minimum_required(VERSION 3.16)
project(clockcfg_drivers C)
if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
  set(CMAKE_BUILD_TYPE Release)
endif()

set(CLKDRV_DIR ${CMAKE_BINARY_DIR}/drivers)
# add_clkdrv(<name> <sources...> [OUTDIR <dir>])
function(add_clkdrv name)
  cmake_parse_arguments(ARG "" "OUTDIR" "" ${ARGN})
  if(NOT ARG_OUTDIR)
    set(ARG_OUTDIR ${CLKDRV_DIR})
  endif()
  add_library(clkdrv_${name} MODULE ${ARG_UNPARSED_ARGUMENTS})
  target_include_directories(clkdrv_${name} PRIVATE ${CMAKE_SOURCE_DIR}/include)
  set_target_properties(clkdrv_${name} PROPERTIES PREFIX "" C_STANDARD 99 C_VISIBILITY_PRESET hidden
                        LIBRARY_OUTPUT_DIRECTORY $<1:${ARG_OUTDIR}> RUNTIME_OUTPUT_DIRECTORY $<1:${ARG_OUTDIR}>)
  if(APPLE)
    set_target_properties(clkdrv_${name} PROPERTIES SUFFIX ".dylib")
  endif()
  if(MSVC)
    target_compile_options(clkdrv_${name} PRIVATE /W4)
  else()
    target_compile_options(clkdrv_${name} PRIVATE -Wall -Wextra -pedantic)
  endif()
endfunction()

add_clkdrv(stm32f407 drivers/stm32f407/clkdrv_stm32f407.c)
# a driver with the wrong ABI version, only for the tests
add_clkdrv(badabi test/bad_abi.c OUTDIR ${CMAKE_BINARY_DIR}/test-drivers)
