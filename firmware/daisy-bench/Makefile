# Daisy Seed3 benchmark firmware, libDaisy conventions (the Makefile of libDaisy's examples). NOT BUILT YET: written without
# the ARM toolchain or a libDaisy checkout at hand. Use build.sh (it checks the toolchain, builds libDaisy, refuses
# fast-math, prints the size) or call make directly after `pnpm bench:prepare`. README.md has the whole procedure.
TARGET = otomancer_bench

# Where libDaisy is checked out and built (make -C $(LIBDAISY_DIR)).
LIBDAISY_DIR ?= ../../../libDaisy
SYSTEM_FILES_DIR = $(LIBDAISY_DIR)/core

# 8 voices on the Seed3. REVERB_LINES=4 builds the "lite" reverb lever of the README (default: the unchanged 8-line core).
REVERB_LINES ?= 8

CORE = ../../core/src
# Every core source, by the same glob as core/CMakeLists.txt (and gen-ldscript.sh): the one list of the core's files.
CORE_SOURCES = $(sort $(wildcard $(CORE)/*.cpp))
CPP_SOURCES = src/main.cpp src/bench_runner.cpp $(CORE_SOURCES)

C_INCLUDES += -Isrc -I../../core/include -I$(CORE) -Igenerated
C_DEFS += -DLLM_MAX_VOICES=8 -DLLM_REVERB_LINES=$(REVERB_LINES)

# The core is C++20. libDaisy's own default standard is older and is overridable.
CPP_STANDARD = -std=gnu++20

# ~19 MB of static storage do not fit the internal RAM: the core's .bss goes to SDRAM (see core_sdram.lds.in). The extra
# linker script is generated from the core source list when make parses this file (BUILD_DIR is libDaisy's: build).
CORE_LDS = build/core_sdram.lds
$(shell mkdir -p build && bash gen-ldscript.sh $(CORE) build > $(CORE_LDS))

include $(SYSTEM_FILES_DIR)/Makefile
# Added after the include so that nothing in libDaisy's Makefile resets it (libDaisy only appends to LDFLAGS).
LDFLAGS += -Wl,-T,$(CURDIR)/$(CORE_LDS)
