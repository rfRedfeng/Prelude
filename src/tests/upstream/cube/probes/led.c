  /* PA0 is sampled after every millisecond tick. PA5 follows the switch. */
  __HAL_RCC_GPIOA_CLK_ENABLE();
  GPIO_InitTypeDef pin = {0};
  pin.Pin = GPIO_PIN_0;
  pin.Mode = GPIO_MODE_INPUT;
  pin.Pull = GPIO_PULLDOWN;
  HAL_GPIO_Init(GPIOA, &pin);
  pin.Pin = GPIO_PIN_5;
  pin.Mode = GPIO_MODE_OUTPUT_PP;
  pin.Pull = GPIO_NOPULL;
  pin.Speed = GPIO_SPEED_FREQ_LOW;
  HAL_GPIO_Init(GPIOA, &pin);
  for (;;) {
    HAL_GPIO_WritePin(GPIOA, GPIO_PIN_5, HAL_GPIO_ReadPin(GPIOA, GPIO_PIN_0));
    HAL_Delay(1);
  }
