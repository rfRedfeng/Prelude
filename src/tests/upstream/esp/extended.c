// ESP-IDF 5.5.6 / 6.1. No software loopback and no GPIO bit-banging.
// SPI2 uses separate command/address/dummy phases, DMA and an external W25Q32JV.
// UART1 uses the UART DMA driver or the original ESP32's dedicated UHCI links.
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "driver/spi_master.h"
#include "driver/uart.h"
#include "driver/i2c_master.h"
#include "esp_attr.h"
#include <stdio.h>
#include <string.h>
#if CONFIG_IDF_TARGET_ESP32
#include "soc/uhci_reg.h"
#include "soc/lldesc.h"
#include "soc/dport_reg.h"
#include "soc/dport_access.h"
#else
#include "driver/uhci.h"
#endif

static DMA_ATTR uint8_t packet[64] __attribute__((aligned(64))) = {0x63, 0x00, 0xa5, 0x7e};
static DMA_ATTR uint8_t buffer[128] __attribute__((aligned(64)));
static volatile size_t received, sent;
#if CONFIG_IDF_TARGET_ESP32
static DMA_ATTR lldesc_t in, out;
static void transfer(void)
{
    DPORT_REG_SET_BIT(DPORT_PERIP_CLK_EN_REG, DPORT_UHCI0_CLK_EN);
    DPORT_REG_CLR_BIT(DPORT_PERIP_RST_EN_REG, DPORT_UHCI0_RST);
    out = (lldesc_t){ .size=4, .length=4, .owner=1, .eof=1, .buf=packet };
    in = (lldesc_t){ .size=128, .owner=1, .buf=buffer };
    REG_WRITE(UHCI_CONF0_REG(0), UHCI_UART1_CE | UHCI_LEN_EOF_EN);
    REG_WRITE(UHCI_PKT_THRES_REG(0), 4);
    REG_WRITE(UHCI_DMA_IN_LINK_REG(0), ((uintptr_t)&in & UHCI_INLINK_ADDR) | UHCI_INLINK_START);
    REG_WRITE(UHCI_DMA_OUT_LINK_REG(0), ((uintptr_t)&out & UHCI_OUTLINK_ADDR) | UHCI_OUTLINK_START);
    vTaskDelay(pdMS_TO_TICKS(6));
    uint32_t status = REG_READ(UHCI_INT_RAW_REG(0));
    if (status & UHCI_OUT_EOF_INT_RAW) sent = 4;
    if (status & UHCI_IN_SUC_EOF_INT_RAW) received = in.length;
}
#else
static bool recv_done(uhci_controller_handle_t ctrl, const uhci_rx_event_data_t *ev, void *arg)
{
    received += ev->recv_size;
    return false;
}
static bool tx_done(uhci_controller_handle_t ctrl, const uhci_tx_done_event_data_t *ev, void *arg)
{
    sent = ev->sent_size;
    return false;
}
static void transfer(void)
{
    uhci_controller_handle_t controller;
    uhci_controller_config_t config = {
        .uart_port = UART_NUM_1, .tx_trans_queue_depth = 2, .max_transmit_size = 64,
        .max_receive_internal_mem = sizeof(buffer), .max_packet_receive = 4, .rx_eof_flags.length_eof = 1,
    };
    ESP_ERROR_CHECK(uhci_new_controller(&config, &controller));
    uhci_event_callbacks_t cb = { .on_rx_trans_event = recv_done, .on_tx_trans_done = tx_done };
    ESP_ERROR_CHECK(uhci_register_event_callbacks(controller, &cb, NULL));
    ESP_ERROR_CHECK(uhci_receive(controller, buffer, sizeof(buffer)));
    ESP_ERROR_CHECK(uhci_transmit(controller, packet, 4));
    vTaskDelay(pdMS_TO_TICKS(6));
}
#endif

void app_main(void)
{
    spi_bus_config_t bus = { .sclk_io_num = 3, .mosi_io_num = 2, .miso_io_num = 5,
        .quadwp_io_num = -1, .quadhd_io_num = -1 };
    spi_device_interface_config_t cfg = { .clock_speed_hz = 1000000, .mode = 3, .spics_io_num = 4,
        .command_bits = 8, .flags = SPI_DEVICE_HALFDUPLEX | SPI_DEVICE_NO_DUMMY, .queue_size = 1 };
    spi_device_handle_t dev;
    ESP_ERROR_CHECK(spi_bus_initialize(SPI2_HOST, &bus, SPI_DMA_CH_AUTO));
    ESP_ERROR_CHECK(spi_bus_add_device(SPI2_HOST, &cfg, &dev));
    spi_transaction_t id = { .cmd=0x9f, .rxlength=32, .rx_buffer=buffer };
    ESP_ERROR_CHECK(spi_device_polling_transmit(dev, &id));
    printf("SPI CMD=%02x%02x%02x\n", buffer[0], buffer[1], buffer[2]);
    spi_transaction_t enable = { .cmd=0x06 };
    ESP_ERROR_CHECK(spi_device_polling_transmit(dev, &enable));
    spi_transaction_ext_t write = { .base={ .cmd=2, .addr=0x1234, .length=32, .tx_buffer=packet,
        .flags=SPI_TRANS_VARIABLE_ADDR }, .address_bits=24 };
    ESP_ERROR_CHECK(spi_device_polling_transmit(dev, &write.base));
    vTaskDelay(pdMS_TO_TICKS(2));
    spi_transaction_ext_t read = { .base={ .cmd=0x0b, .addr=0x1234, .rxlength=32, .rx_buffer=buffer,
        .flags=SPI_TRANS_VARIABLE_ADDR | SPI_TRANS_VARIABLE_DUMMY }, .address_bits=24, .dummy_bits=8 };
    ESP_ERROR_CHECK(spi_device_polling_transmit(dev, &read.base));
    printf("SPI ADDR=%02x%02x%02x%02x\n", buffer[0], buffer[1], buffer[2], buffer[3]);
    ESP_ERROR_CHECK(spi_bus_remove_device(dev));
    ESP_ERROR_CHECK(spi_bus_free(SPI2_HOST));
    memset(buffer, 0, sizeof(buffer));
    i2c_master_bus_config_t i2c = { .i2c_port=0, .scl_io_num=1, .sda_io_num=0,
        .clk_source=I2C_CLK_SRC_DEFAULT, .glitch_ignore_cnt=7 };
    i2c_master_bus_handle_t master;
    ESP_ERROR_CHECK(i2c_new_master_bus(&i2c, &master));
    printf("I2C ALT=%d\n", i2c_master_probe(master, 0x23, 10));
    uart_config_t uart = { .baud_rate = 115200, .data_bits = UART_DATA_8_BITS, .parity = UART_PARITY_DISABLE,
        .stop_bits = UART_STOP_BITS_1, .source_clk = UART_SCLK_DEFAULT };
    ESP_ERROR_CHECK(uart_param_config(UART_NUM_1, &uart));
#if CONFIG_IDF_TARGET_ESP32
    ESP_ERROR_CHECK(uart_set_pin(UART_NUM_1, 19, 18, -1, -1));
#else
    ESP_ERROR_CHECK(uart_set_pin(UART_NUM_1, 7, 6, -1, -1));
#endif
    transfer();
    printf("UART DMA sent=%u recv=%u data=%02x%02x%02x%02x\n", (unsigned)sent, (unsigned)received,
        buffer[0], buffer[1], buffer[2], buffer[3]);
}
