import mqtt from '../../sensor-sdk/examples/mqtt-uart.binding.json' with { type: 'json' };

export { mqtt };
export const com = { ...mqtt, id: 'cosim.com-uart.v1', match: { ...mqtt.match, mpn: 'PC 串口连接器' } };
