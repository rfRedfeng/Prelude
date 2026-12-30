ENTRY(reset)
MEMORY {
    FLASH (rx) : ORIGIN = 0x08000000, LENGTH = flash_bytes
    RAM (rw) : ORIGIN = 0x20000000, LENGTH = ram_bytes
}
stack_top = ORIGIN(RAM) + LENGTH(RAM);
SECTIONS {
    .text : { KEEP(*(.vectors)) *(.text*) *(.rodata*) } > FLASH
    .data : { *(.data*) } > RAM AT> FLASH
    .bss : { *(.bss*) *(COMMON) } > RAM
    ASSERT(SIZEOF(.data) == 0 && SIZEOF(.bss) == 0, "probe has no C runtime")
}
