// STM32CubeF1. Reset clock (8 MHz HSI), standard-mode I2C1, no software bus.
#include "stm32f1xx_hal.h"

static I2C_HandleTypeDef i2c;
static volatile int completion;
void __libc_init_array(void) {} // Freestanding C, no static constructors.
void SysTick_Handler(void) { HAL_IncTick(); }
void I2C1_EV_IRQHandler(void) { HAL_I2C_EV_IRQHandler(&i2c); }
void I2C1_ER_IRQHandler(void) { HAL_I2C_ER_IRQHandler(&i2c); }
void HAL_I2C_MasterTxCpltCallback(I2C_HandleTypeDef *h) { if (h == &i2c) completion = 1; }
void HAL_I2C_MasterRxCpltCallback(I2C_HandleTypeDef *h) { if (h == &i2c) completion = 2; }
void HAL_I2C_ErrorCallback(I2C_HandleTypeDef *h) { if (h == &i2c) completion = -1; }

void HAL_I2C_MspInit(I2C_HandleTypeDef *h) {
    if (h->Instance != I2C1) return;
    __HAL_RCC_AFIO_CLK_ENABLE();
    __HAL_RCC_GPIOB_CLK_ENABLE();
    __HAL_RCC_I2C1_CLK_ENABLE();
#ifdef REMAP
    __HAL_AFIO_REMAP_I2C1_ENABLE();
    uint32_t pins = GPIO_PIN_8 | GPIO_PIN_9;
#else
    uint32_t pins = GPIO_PIN_6 | GPIO_PIN_7;
#endif
    GPIO_InitTypeDef bus = { .Pin = pins, .Mode = GPIO_MODE_AF_OD,
        .Pull = GPIO_NOPULL, .Speed = GPIO_SPEED_FREQ_HIGH };
    HAL_GPIO_Init(GPIOB, &bus);
    HAL_NVIC_SetPriority(I2C1_EV_IRQn, 1, 0);
    HAL_NVIC_SetPriority(I2C1_ER_IRQn, 0, 0);
    HAL_NVIC_EnableIRQ(I2C1_EV_IRQn);
    HAL_NVIC_EnableIRQ(I2C1_ER_IRQn);
}

static int done(int expected) {
    uint32_t start = HAL_GetTick();
    while (!completion && HAL_GetTick() - start < 40) {}
    return completion == expected;
}

static int valid(uint8_t *word) {
    uint8_t crc = 0xff;
    for (int i = 0; i < 2; ++i) {
        crc ^= word[i];
        for (int bit = 0; bit < 8; ++bit)
            crc = (crc << 1) ^ ((crc & 0x80) ? 0x31 : 0);
    }
    return crc == word[2];
}

int main(void) {
    HAL_Init();
    __HAL_RCC_GPIOA_CLK_ENABLE();
    GPIO_InitTypeDef led = { .Pin = GPIO_PIN_5, .Mode = GPIO_MODE_OUTPUT_PP,
        .Speed = GPIO_SPEED_FREQ_LOW, .Pull = GPIO_NOPULL };
    HAL_GPIO_Init(GPIOA, &led);
    i2c.Instance = I2C1;
    i2c.Init.ClockSpeed = 100000;
    i2c.Init.DutyCycle = I2C_DUTYCYCLE_2;
    i2c.Init.AddressingMode = I2C_ADDRESSINGMODE_7BIT;
    i2c.Init.DualAddressMode = I2C_DUALADDRESS_DISABLE;
    i2c.Init.GeneralCallMode = I2C_GENERALCALL_DISABLE;
    i2c.Init.NoStretchMode = I2C_NOSTRETCH_DISABLE;
    if (HAL_I2C_Init(&i2c) != HAL_OK) for (;;) {}
#ifdef WIRE_TEST
    static uint8_t bytes[] = { 0xa5, 0x19 };
    int ack = HAL_I2C_Master_Transmit_IT(&i2c, 0x52 << 1, bytes, sizeof bytes) == HAL_OK && done(1);
    HAL_GPIO_WritePin(GPIOA, GPIO_PIN_5, ack ? GPIO_PIN_SET : GPIO_PIN_RESET);
    for (;;) {}
#else
    static uint8_t cmd[] = { 0x2c, 0x06 };
    static uint8_t data[6];
    int hot = 0;
    for (;;) {
        completion = 0;
        int ok = HAL_I2C_Master_Transmit_IT(&i2c, 0x44 << 1, cmd, sizeof cmd) == HAL_OK && done(1);
        if (ok) {
            completion = 0;
            ok = HAL_I2C_Master_Receive_IT(&i2c, 0x44 << 1, data, sizeof data) == HAL_OK && done(2);
        }
        unsigned raw = data[0] * 256u + data[1];
        int centi = (int)((raw * 17500u + 32767u) / 65535u) - 4500;
        if (!ok || !valid(data) || !valid(data + 3) || centi <= 2800) hot = 0;
        else if (centi >= 3000) hot = 1;
        HAL_GPIO_WritePin(GPIOA, GPIO_PIN_5, hot ? GPIO_PIN_SET : GPIO_PIN_RESET);
        HAL_Delay(5);
    }
#endif
}
