#include <stdio.h>
#include <inttypes.h>
#include "driver/gpio.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

void app_main(void)
{
    const gpio_config_t button = {
        .pin_bit_mask = 1ULL << GPIO_NUM_4,
        .mode = GPIO_MODE_INPUT,
    };
    const gpio_config_t leds = {
        .pin_bit_mask = (1ULL << GPIO_NUM_5) | (1ULL << GPIO_NUM_2),
        .mode = GPIO_MODE_OUTPUT,
    };
    ESP_ERROR_CHECK(gpio_config(&button));
    ESP_ERROR_CHECK(gpio_config(&leds));
    int last = -1;
    for (;;) {
        int key = gpio_get_level(GPIO_NUM_4);
        if (key != last) {
            ESP_ERROR_CHECK(gpio_set_level(GPIO_NUM_5, key));
            // Both edges must reach the circuit, including within one host advance.
            ESP_ERROR_CHECK(gpio_set_level(GPIO_NUM_2, 1));
            ESP_ERROR_CHECK(gpio_set_level(GPIO_NUM_2, 0));
            printf("PROBE %s IO4=%d us=%" PRId64 "\n", CONFIG_IDF_TARGET, key, esp_timer_get_time());
            last = key;
        }
        vTaskDelay(pdMS_TO_TICKS(1));
    }
}
