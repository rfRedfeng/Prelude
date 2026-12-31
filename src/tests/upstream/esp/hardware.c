#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "driver/i2c_master.h"
#include "driver/uart.h"
#include <stdio.h>
#include "driver/spi_master.h"
#include "esp_attr.h"

static DMA_ATTR uint8_t tx[4] = {0x9f};
static DMA_ATTR uint8_t rx[4];

void app_main(void)
{
    spi_bus_config_t bus = {
        .sclk_io_num = 2, .mosi_io_num = 3, .miso_io_num = 4,
        .quadwp_io_num = -1, .quadhd_io_num = -1,
    };
    spi_device_interface_config_t cfg = {
        .clock_speed_hz = 1000000, .mode = 0, .spics_io_num = 5, .queue_size = 1,
    };
    spi_device_handle_t dev;
    ESP_ERROR_CHECK(spi_bus_initialize(SPI2_HOST, &bus, SPI_DMA_CH_AUTO));
    ESP_ERROR_CHECK(spi_bus_add_device(SPI2_HOST, &cfg, &dev));
    spi_transaction_t tr = { .length = 32, .tx_buffer = tx, .rx_buffer = rx };
    ESP_ERROR_CHECK(spi_device_polling_transmit(dev, &tr));
    printf("SPI2 DMA flash=%02x%02x%02x\n", rx[1], rx[2], rx[3]);
    uart_config_t uart = { .baud_rate = 115200, .data_bits = UART_DATA_8_BITS, .parity = UART_PARITY_DISABLE, .stop_bits = UART_STOP_BITS_1, .source_clk = UART_SCLK_DEFAULT };
    ESP_ERROR_CHECK(uart_param_config(UART_NUM_1, &uart));
#if CONFIG_IDF_TARGET_ESP32
    ESP_ERROR_CHECK(uart_set_pin(UART_NUM_1, 18, 19, -1, -1));
#else
    ESP_ERROR_CHECK(uart_set_pin(UART_NUM_1, 6, 7, -1, -1));
#endif
    ESP_ERROR_CHECK(uart_driver_install(UART_NUM_1, 512, 0, 0, NULL, 0));
    uart_write_bytes(UART_NUM_1, "Z", 1);
    uint8_t byte = 0;
    int got = uart_read_bytes(UART_NUM_1, &byte, 1, pdMS_TO_TICKS(5));
    printf("UART1 got=%d byte=%02x\n", got, byte);
    i2c_master_bus_config_t config = { .i2c_port = 0, .scl_io_num = 0, .sda_io_num = 1, .clk_source = I2C_CLK_SRC_DEFAULT, .glitch_ignore_cnt = 7 };
    i2c_master_bus_handle_t handle;
    ESP_ERROR_CHECK(i2c_new_master_bus(&config, &handle));
    int ack = i2c_master_probe(handle, 0x23, 10);
    printf("I2C0 ack=%d\n", ack);
    if (ack != ESP_OK) return;
    const i2c_device_config_t sensor = {
        .dev_addr_length = I2C_ADDR_BIT_LEN_7, .device_address = 0x23, .scl_speed_hz = 100000,
    };
    i2c_master_dev_handle_t light;
    ESP_ERROR_CHECK(i2c_master_bus_add_device(handle, &sensor, &light));
    const uint8_t command = 0x23;
    ESP_ERROR_CHECK(i2c_master_transmit(light, &command, 1, 20));
    vTaskDelay(pdMS_TO_TICKS(24));
    uint8_t data[2] = {0};
    ESP_ERROR_CHECK(i2c_master_receive(light, data, 2, 20));
    printf("BH1750 raw=%u\n", (unsigned)data[0] * 256 + data[1]);
}
