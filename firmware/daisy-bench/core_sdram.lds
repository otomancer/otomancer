/* Extra linker script (passed with -T after libDaisy's own): the core's static storage (~19 MB: Engine with its delay and
 * reverb lines, 16.7 MB of wavetables) goes to SDRAM instead of the 512 KB of internal RAM. INSERT BEFORE .bss makes
 * these output sections win the matching input sections over libDaisy's own .bss. Object file names are those of
 * libDaisy's flat build directory (build/<name>.o). If libDaisy's memory region is not called SDRAM, change it here. */
SECTIONS
{
  .llm_core_bss (NOLOAD) : ALIGN(32)
  {
    __llm_core_bss_start = .;
    *c_api.o(.bss .bss.* COMMON)
    *engine.o(.bss .bss.* COMMON)
    *effects.o(.bss .bss.* COMMON)
    *modulation.o(.bss .bss.* COMMON)
    *pattern.o(.bss .bss.* COMMON)
    *wavetables.o(.bss .bss.* COMMON)
    . = ALIGN(32);
    __llm_core_bss_end = .;
  } > SDRAM
}
INSERT BEFORE .bss;
