// Part of buses.c, compiled with PRELUDE_BUS_DISPLAY. The only paths into
// the display are the same GPIO and I2C transactions used by the sensors.
enum { WIDTH = 21, HEIGHT = 8 };
typedef struct { char cells[WIDTH]; unsigned used; } Row;

// Original 5x7 glyphs. Each byte encodes one vertical column, top pixel first.
static const uint8_t font[][5] = {
    ['0'] = {62,81,73,69,62}, ['1'] = {0,66,127,64,0}, ['2'] = {98,81,73,73,70},
    ['3'] = {34,65,73,73,54}, ['4'] = {28,18,17,127,16}, ['5'] = {39,69,69,69,57},
    ['6'] = {62,73,73,73,50}, ['7'] = {1,97,17,9,7}, ['8'] = {54,73,73,73,54},
    ['9'] = {38,73,73,73,62}, ['A'] = {126,9,9,9,126}, ['B'] = {127,73,73,73,54},
    ['C'] = {62,65,65,65,34}, ['D'] = {127,65,65,65,62}, ['E'] = {127,73,73,73,65},
    ['F'] = {127,9,9,9,1}, ['H'] = {127,8,8,8,127}, ['I'] = {0,65,127,65,0},
    ['K'] = {127,8,20,34,65}, ['L'] = {127,64,64,64,64}, ['M'] = {127,2,12,2,127},
    ['O'] = {62,65,65,65,62}, ['P'] = {127,9,9,9,6}, ['R'] = {127,9,25,41,70},
    ['S'] = {38,73,73,73,50}, ['T'] = {1,1,127,1,1}, ['U'] = {63,64,64,64,63},
    ['W'] = {127,32,24,32,127}, ['X'] = {99,20,8,20,99}, ['Y'] = {3,4,120,4,3},
    ['Z'] = {97,81,73,69,67}, ['-'] = {8,8,8,8,8}, ['.'] = {0,96,96,0,0},
    [':'] = {0,54,54,0,0}, ['/'] = {64,32,24,4,2}, ['>'] = {0,65,34,20,8},
    ['%'] = {67,35,16,108,98},
};

static void append(Row *r, char ch) {
    if (r->used < WIDTH) r->cells[r->used++] = ch;
}
static void text(Row *r, const char *s) { while (*s) append(r, *s++); }
static void decimal(Row *r, unsigned n) {
    if (n == BUS_ERROR) { text(r, "--"); return; }
    if (n >= 10) decimal(r, n / 10);
    append(r, '0' + n % 10);
}
static void hex(Row *r, unsigned n) {
    if (n == BUS_ERROR) { text(r, "--"); return; }
    append(r, "0123456789ABCDEF"[(n >> 4) & 15]);
    append(r, "0123456789ABCDEF"[n & 15]);
}
static void fixed(Row *r, int value, int scale) {
    if (value < 0) { append(r, '-'); value = -value; }
    decimal(r, value / scale);
    append(r, '.');
    while (scale > 1) {
        scale /= 10;
        append(r, '0' + value / scale % 10);
    }
}
static void axis(Row *r, unsigned index) {
    if (RESULT(6) != 0xd4) { text(r, "--"); return; }
    // L3GD20 set to ±250 dps, 8.75 mdps/LSB. Round to 0.01 dps.
    int n = (int16_t)RESULT(7 + index) * 7;
    fixed(r, (n + (n < 0 ? -4 : 4)) / 8, 100);
}
static void format_rows(Row rows[HEIGHT], unsigned dht_attempted) {
    for (unsigned i = 0; i < HEIGHT; i++) rows[i].used = 0;
    Row *r = rows;
    text(r, "I2C 76:"); hex(r, RESULT(2)); text(r, " BP:");
    if (RESULT(3) == BUS_ERROR) text(r, "--");
    else fixed(r, (int32_t)RESULT(4), 10);
    append(r++, 'C');
    text(r, "23:"); decimal(r, RESULT(0)); text(r, " 5C:"); decimal(r, RESULT(1)); text(r++, " LX");
    text(r, "P:"); decimal(r, RESULT(3)); text(r, " PA BUSY:"); hex(r++, RESULT(5));
    text(r, "DHT11 ");
    if (!dht_attempted) text(r, "WAIT");
    else if (RESULT(18) == BUS_ERROR) text(r, "ERR");
    else {
        decimal(r, RESULT(19)); text(r, "C "); decimal(r, RESULT(18));
        text(r, "% SUM:"); hex(r, (RESULT(18) + RESULT(19)) & 255);
    }
    r++;
    text(r, "SPI "); hex(r, RESULT(6)); text(r, " X:"); axis(r, 0); text(r++, " DPS");
    text(r, "Y:"); axis(r, 1); text(r, " Z:"); axis(r++, 2);
    text(r, "F:");
    for (int shift = 16; shift >= 0; shift -= 8) hex(r, RESULT(10) >> shift);
    text(r, " BUSY:"); hex(r, RESULT(12)); append(r, '/'); hex(r++, RESULT(16));
    hex(r, RESULT(11)); append(r, '>'); hex(r, RESULT(13)); append(r, '/');
    hex(r, RESULT(14)); append(r, '>'); hex(r, RESULT(15)); append(r, '>'); hex(r, RESULT(17));
    const unsigned pass = RESULT(10) == 0xef4016 && RESULT(11) == 0xff && (RESULT(12) & 1)
        && RESULT(13) == 0xa5 && RESULT(14) == 0x5a && RESULT(15) == 0xa5
        && (RESULT(16) & 1) && RESULT(17) == 0xff;
    text(r, pass ? " OK" : " ERR");
}

static int send_span(unsigned page, const Row *row, unsigned first, unsigned end) {
    const unsigned column = first * 6;
    int ok = i2c_start() && i2c_send(0x3c << 1) && i2c_send(0)
        && i2c_send(0xb0 + page) && i2c_send(column & 15) && i2c_send(0x10 | (column >> 4));
    i2c_stop();
    ok = ok && i2c_start() && i2c_send(0x3c << 1) && i2c_send(0x40);
    for (unsigned i = first; ok && i < end; i++) {
        for (unsigned x = 0; ok && x < 5; x++) ok = i2c_send(font[(unsigned char)row->cells[i]][x]);
        ok = ok && i2c_send(0);
    }
    i2c_stop();
    return ok;
}

static void render(Row rows[HEIGHT], char previous[HEIGHT][WIDTH]) {
    for (unsigned y = 0; y < HEIGHT; y++) {
        Row *row = &rows[y];
        while (row->used < WIDTH) append(row, ' ');
        unsigned first = 0, end = WIDTH;
        while (first < end && row->cells[first] == previous[y][first]) first++;
        if (first == end) continue;
        while (end > first && row->cells[end - 1] == previous[y][end - 1]) end--;
        if (send_span(y, row, first, end))
            for (unsigned i = first; i < end; i++) previous[y][i] = row->cells[i];
    }
}

// One LF-delimited JSON object per sample, with number fields unquoted.
// Missing measurements stay null. UART remains usable without a broker.
static void serial(const char *s) { while (*s) uart_byte(*s++); }
static void emit(const Row *r) {
    for (unsigned i = 0; i < r->used; i++) uart_byte(r->cells[i]);
}
static void measurement(const char *key, unsigned value) {
    Row r;
    serial(key);
    if (value == BUS_ERROR) serial("null");
    else { r.used = 0; decimal(&r, value); emit(&r); }
}
static void telemetry(void) {
    Row r;
    serial("{\"fw\":\""); serial(PRELUDE_VERSION); serial("\"");
    measurement(",\"lx1\":", RESULT(0));
    measurement(",\"lx2\":", RESULT(1));
    measurement(",\"pa\":", RESULT(3));
    serial(",\"bmp_c\":");
    if (RESULT(3) == BUS_ERROR) serial("null");
    else { r.used = 0; fixed(&r, (int32_t)RESULT(4), 10); emit(&r); }
    measurement(",\"dht_c\":", RESULT(19));
    measurement(",\"rh\":", RESULT(18));
    for (unsigned n = 0; n < 3; n++) {
        serial(n == 0 ? ",\"x_dps\":" : n == 1 ? ",\"y_dps\":" : ",\"z_dps\":");
        if (RESULT(6) != 0xd4) serial("null");
        else { r.used = 0; axis(&r, n); emit(&r); }
    }
    serial(",\"jedec\":\"");
    r.used = 0;
    for (int shift = 16; shift >= 0; shift -= 8) hex(&r, RESULT(10) >> shift);
    emit(&r); serial("\"");
    measurement(",\"page_end\":", RESULT(13));
    measurement(",\"page_start\":", RESULT(14));
    measurement(",\"erased\":", RESULT(17));
    serial("}\n");
}

static void run_dashboard(void) {
    Row rows[HEIGHT];
    char previous[HEIGHT][WIDTH];
    for (unsigned y = 0; y < HEIGHT; y++)
        for (unsigned x = 0; x < WIDTH; x++) previous[y][x] = 0;
    check_flash();  // Destructive virtual test, once per reset.
    unsigned attempted = 0, last_dht = 0;
    for (;;) {
        const unsigned start = RESULT(31);
        i2c_write(0x23, 0x20, -1); i2c_write(0x5c, 0x20, -1);
        for (unsigned i = 2; i <= 9; i++) RESULT(i) = BUS_ERROR;
        read_pressure();
        read_gyro();
        wait_ms(125);
        RESULT(0) = lux(0x23); RESULT(1) = lux(0x5c);
        if ((!attempted && RESULT(31) >= 1000) || (attempted && RESULT(31) - last_dht >= 2000)) {
            RESULT(18) = RESULT(19) = BUS_ERROR;
            read_dht(18);
            last_dht = RESULT(31);
            attempted = 1;
        }
        format_rows(rows, attempted);
        i2c_write(0x3c, 0, 0xaf);
        render(rows, previous);
        telemetry();
        const unsigned spent = RESULT(31) - start;
        if (spent < 525) wait_ms(525 - spent);
    }
}
