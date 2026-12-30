#include <stdbool.h>
#include "layout.h"
#include "esp_log.h"
#include "esp_timer.h"

#define TICK_US 500
#define PERIOD_TICKS 20     // 10 ms per PWM cycle
#define CYCLES_PER_STEP 3
#define MIN_HIGH_TICKS 2    // 10%
#define MAX_HIGH_TICKS 18   // 90%

// This task-dispatched timer runs software PWM on the MCU. The LED has
// no separate brightness input: its only drive is the voltage at IO7.
static void pwm_tick(void *arg)
{
    static int phase;
    static int cycles;
    static int high_ticks = MIN_HIGH_TICKS;
    static int step = 1;
    static int width;
    // External 10 kΩ pull-ups, contacts close to GND. Sample only at
    // cycle boundaries, so an input change never truncates a pulse.
    if (phase == 0) {
        const bool on = gpio_get_level(FORCE_ON) == 0;
        const bool off = gpio_get_level(FORCE_OFF) == 0;
        width = off ? 0 : on ? PERIOD_TICKS : high_ticks;
        ESP_ERROR_CHECK(gpio_set_level(LED_PIN, width != 0));
    } else if (phase == width) {
        ESP_ERROR_CHECK(gpio_set_level(LED_PIN, 0));
    }

    if (++phase == PERIOD_TICKS) {
        phase = 0;
        if (++cycles == CYCLES_PER_STEP) {
            cycles = 0;
            if (high_ticks == MAX_HIGH_TICKS)
                step = -1;
            if (high_ticks == MIN_HIGH_TICKS)
                step = 1;
            high_ticks += step;
        }
    }
}

void app_main(void)
{
    const gpio_config_t keys = {
        .pin_bit_mask = (1ULL << FORCE_ON) | (1ULL << FORCE_OFF),
        .mode = GPIO_MODE_INPUT,
        .pull_up_en = GPIO_PULLUP_DISABLE,
        .pull_down_en = GPIO_PULLDOWN_DISABLE,
        .intr_type = GPIO_INTR_DISABLE,
    };
    ESP_ERROR_CHECK(gpio_config(&keys));

    // Start low without the weak pull-up enabled by gpio_reset_pin().
    const gpio_config_t output = {
        .pin_bit_mask = 1ULL << LED_PIN,
        .mode = GPIO_MODE_OUTPUT,
        .pull_up_en = GPIO_PULLUP_DISABLE,
        .pull_down_en = GPIO_PULLDOWN_DISABLE,
        .intr_type = GPIO_INTR_DISABLE,
    };
    ESP_ERROR_CHECK(gpio_set_level(LED_PIN, 0));
    ESP_ERROR_CHECK(gpio_config(&output));

    const esp_timer_create_args_t config = {
        .callback = pwm_tick,
        .dispatch_method = ESP_TIMER_TASK,
        .name = "pwm_breath",
    };
    esp_timer_handle_t timer;
    ESP_ERROR_CHECK(esp_timer_create(&config, &timer));
    ESP_LOGI("PWM", "GPIO%d software PWM: %d us/period, %d periods/step",
             LED_PIN, TICK_US * PERIOD_TICKS, CYCLES_PER_STEP);
    ESP_LOGI("PWM", "Active low: GPIO%d ON, GPIO%d OFF (priority)", FORCE_ON, FORCE_OFF);
    ESP_ERROR_CHECK(esp_timer_start_periodic(timer, TICK_US));
}
