#include <stdio.h>
#include "driver/i2c_master.h"
#include "esp_rom_sys.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
static bool valid(const uint8_t *p) {
    uint8_t c = 255;
    for(int i=0;i<2;++i) {
        c ^= p[i];
        for(int b=0;b<8;++b) c = (c << 1) ^ ((c & 128) ? 0x31 : 0);
    }
    return c == p[2];
}
void app_main(void) {
    const i2c_master_bus_config_t bus = {.i2c_port=0,.sda_io_num=5,.scl_io_num=6,.clk_source=I2C_CLK_SRC_DEFAULT,.glitch_ignore_cnt=7};
    const i2c_device_config_t dev = {.dev_addr_length=I2C_ADDR_BIT_LEN_7,.device_address=0x44,.scl_speed_hz=100000,.scl_wait_us=30000};
    i2c_master_bus_handle_t link;
    i2c_master_dev_handle_t part;
    ESP_ERROR_CHECK(i2c_new_master_bus(&bus,&link));
    ESP_ERROR_CHECK(i2c_master_bus_add_device(link,&dev,&part));
    while(1) {
        const uint8_t cmd[2]={0x24,0};
        uint8_t b[6]={0};
        esp_err_t rc=i2c_master_transmit(part,cmd,2,100);
        if(rc==ESP_OK) {
            esp_rom_delay_us(16000);
            rc=i2c_master_receive(part,b,6,100);
        }
        if(rc!=ESP_OK) {
            ESP_LOGE("SHT31","read failed %s", esp_err_to_name(rc));
        } else if(!valid(b)||!valid(b+3)) {
            ESP_LOGE("SHT31","CRC error");
        } else {
            int t=(((b[0]*256+b[1])*17500+32767)/65535)-4500;
            int h=((b[3]*256+b[4])*10000+32767)/65535;
            ESP_LOGI("SHT31","t=%s%d.%02d rh=%d.%02d CRC=ok",t<0?"-":"",abs(t)/100,abs(t)%100,h/100,h%100);
        }
        vTaskDelay(pdMS_TO_TICKS(100));
    }
}
