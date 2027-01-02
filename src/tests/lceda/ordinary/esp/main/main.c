// ESP32-C3. Only light the status LED after reading JEDEC ID over real pins.
#include "driver/gpio.h"
#include "driver/spi_master.h"
#include "esp_attr.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include <stdio.h>
static DMA_ATTR uint8_t command[4] = {0x9f};
static DMA_ATTR uint8_t reply[4];
void app_main(void) {
    const gpio_num_t lamp = GPIO_NUM_3;
    ESP_ERROR_CHECK(gpio_set_direction(lamp, GPIO_MODE_OUTPUT));
    ESP_ERROR_CHECK(gpio_set_level(lamp, 0));
    const spi_bus_config_t wires = {
        .sclk_io_num = 6, .mosi_io_num = 7, .miso_io_num = 4,
        .quadwp_io_num = -1, .quadhd_io_num = -1,
    };
    const spi_device_interface_config_t flash = {
        .spics_io_num = 5, .mode = 0, .clock_speed_hz = 1000000, .queue_size = 1,
    };
    spi_device_handle_t handle;
    ESP_ERROR_CHECK(spi_bus_initialize(SPI2_HOST, &wires, SPI_DMA_CH_AUTO));
    ESP_ERROR_CHECK(spi_bus_add_device(SPI2_HOST, &flash, &handle));
    spi_transaction_t transfer = {.length = 32, .tx_buffer = command, .rx_buffer = reply};
    ESP_ERROR_CHECK(spi_device_polling_transmit(handle, &transfer));
    const int valid = reply[1]==0xef && reply[2]==0x40 && reply[3]==0x16;
    ESP_ERROR_CHECK(gpio_set_level(lamp, valid));
    printf("QA18 id=%02X%02X%02X gpio3=%d\n", reply[1], reply[2], reply[3], valid);
    fflush(stdout);
    for (;;) vTaskDelay(pdMS_TO_TICKS(100));
}
