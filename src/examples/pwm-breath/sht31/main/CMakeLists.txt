# Reuse the unmodified standalone PWM entry as the joint project's initializer.
set(PWM_SOURCE "${CMAKE_CURRENT_LIST_DIR}/../../main/main.c")
idf_component_register(SRCS "sht31.c" "${PWM_SOURCE}"
                       INCLUDE_DIRS "." "../../main"
                       REQUIRES esp_driver_gpio esp_driver_i2c esp_timer)
set_source_files_properties("${PWM_SOURCE}" PROPERTIES COMPILE_DEFINITIONS "app_main=pwm_start")
if(PWM_LAYOUT)
    target_compile_definitions(${COMPONENT_LIB} PRIVATE PWM_LAYOUT=1)
endif()
