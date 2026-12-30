// Write-only I²C peer. SDA and SCL are private terminal IDs, independent of the MCU.
export function receiver(address) {
  const sda = 81, scl = 37;
  const bytes = [], addresses = [];
  let clock = true, data = true, ack = false;
  let active = false, addressed = false, count = 0, value = 0;
  const port = {
    pad: id => ({ high: false, low: id === sda && ack, pullDown: false, pullUp: false }),
    receive(levels) {
      const nextClock = levels.get(scl), nextData = levels.get(sda);
      const priorAck = ack;
      if (clock && nextClock && data !== nextData) {
        active = !nextData; // START or STOP
        addressed = false;
        count = value = 0;
      }
      if (active && !clock && nextClock) {
        if (++count <= 8) value = value * 2 + Number(nextData);
        if (count === 8) {
          if (addressed) bytes.push(value);
          else {
            addressed = value === address * 2;
            addresses.push({ byte: value, matched: addressed });
            if (!addressed) active = false; // Ignore the remainder until the next START.
          }
        }
      }
      if (active && clock && !nextClock) {
        ack = count === 8 && addressed;
        if (count === 9) count = value = 0;
      }
      clock = nextClock;
      data = nextData;
      return priorAck !== ack;
    },
  };
  return { bytes, addresses, device: { uid: 'peer', ref: 'RX1', nets: new Map([[sda, 'SDA'], [scl, 'SCL']]), port } };
}
