#pragma once
#include "driver/gpio.h"

#define LED_PIN GPIO_NUM_7
#define SDA_PIN GPIO_NUM_4
#ifdef PWM_LAYOUT
#define SCL_PIN GPIO_NUM_5
#define FORCE_ON GPIO_NUM_6
#define FORCE_OFF GPIO_NUM_8
#else
#define SCL_PIN GPIO_NUM_8
#define FORCE_ON GPIO_NUM_5
#define FORCE_OFF GPIO_NUM_6
#endif
