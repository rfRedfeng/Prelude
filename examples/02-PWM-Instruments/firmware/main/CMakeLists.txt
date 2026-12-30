idf_component_register(SRCS "sht31.c" "main.c"
                       INCLUDE_DIRS "."
                       REQUIRES esp_driver_gpio esp_driver_i2c esp_timer)
set_source_files_properties("main.c" PROPERTIES COMPILE_DEFINITIONS "app_main=pwm_start")
# The supplied schematic uses IO4/5 for I2C and IO6/8 for the switches.
target_compile_definitions(${COMPONENT_LIB} PRIVATE PWM_LAYOUT=1)
