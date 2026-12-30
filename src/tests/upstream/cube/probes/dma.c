  /* DMA1 Channel 1 copies four words between separate SRAM regions. */
  __HAL_RCC_DMA1_CLK_ENABLE();
  DMA_HandleTypeDef dma = {0};
  dma.Instance = DMA1_Channel1;
  dma.Init.Direction = DMA_MEMORY_TO_MEMORY;
  dma.Init.PeriphInc = DMA_PINC_ENABLE;
  dma.Init.MemInc = DMA_MINC_ENABLE;
  dma.Init.PeriphDataAlignment = DMA_PDATAALIGN_WORD;
  dma.Init.MemDataAlignment = DMA_MDATAALIGN_WORD;
  dma.Init.Mode = DMA_NORMAL;
  dma.Init.Priority = DMA_PRIORITY_LOW;
  static volatile uint32_t source_words[4] = { 0x12345678, 0x13579bdf, 0x2468ace0, 0xfedcba98 };
  static volatile uint32_t copied_words[4];
  static volatile uint32_t dma_result;
  if (HAL_DMA_Init(&dma) != HAL_OK) Error_Handler();
  if (HAL_DMA_Start(&dma, (uint32_t)source_words, (uint32_t)copied_words, 4) != HAL_OK) Error_Handler();
  dma_result = 1;
  if (HAL_DMA_PollForTransfer(&dma, HAL_DMA_FULL_TRANSFER, 20) != HAL_OK) Error_Handler();
  for (unsigned i = 0; i < 4; ++i) {
    if (copied_words[i] != source_words[i]) Error_Handler();
  }
  dma_result = 2;
  HAL_GPIO_WritePin(GPIOC, GPIO_PIN_14, GPIO_PIN_SET);
