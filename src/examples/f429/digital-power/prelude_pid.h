// Prelude F4 simulator only. Do not enable PRELUDE_PID_VIRTUAL on hardware.
// Without it, all parameters stay local and there is no virtual bus access.
#ifndef PRELUDE_PID_H
#define PRELUDE_PID_H
#include <stdint.h>
typedef struct {
    int32_t kp, ki, kd;  // Q12 gains per sample
    uint32_t target_mv;
    uint32_t seq;
} prelude_pid;

#ifdef PRELUDE_PID_VIRTUAL
#define PRELUDE_PID_REG(i) (*(volatile uint32_t *)(0x50fff000u + 4u * (i)))
#endif

static inline void pid_open(volatile prelude_pid *p, uint32_t period_us) {
    p->seq = 0;
#ifdef PRELUDE_PID_VIRTUAL
    PRELUDE_PID_REG(0) = 0x50494431u;
    PRELUDE_PID_REG(2) = (uint32_t)p->kp;
    PRELUDE_PID_REG(3) = (uint32_t)p->ki;
    PRELUDE_PID_REG(4) = (uint32_t)p->kd;
    PRELUDE_PID_REG(5) = p->target_mv;
    PRELUDE_PID_REG(6) = period_us;
#else
    (void)period_us;
#endif
}

// Call once at the beginning of each control period. The simulator
// guarantees that the pending frame remains immutable until this ACK.
static inline void pid_poll(volatile prelude_pid *p) {
#ifdef PRELUDE_PID_VIRTUAL
    uint32_t seq = PRELUDE_PID_REG(1);
    if (p->seq == seq) return;
    p->kp = (int32_t)PRELUDE_PID_REG(2);
    p->ki = (int32_t)PRELUDE_PID_REG(3);
    p->kd = (int32_t)PRELUDE_PID_REG(4);
    p->target_mv = PRELUDE_PID_REG(5);
    p->seq = seq;
#else
    (void)p;
#endif
}

// Publish the sampled feedback and PWM command after programming the timer.
// duty_bp is 0..10000. This ACK must follow the control calculation.
static inline void pid_publish_status(const volatile prelude_pid *p, uint32_t feedback_mv,
                                      uint32_t duty_bp, int32_t saturated) {
#ifdef PRELUDE_PID_VIRTUAL
    // Upper two bits: 00 unknown, 01 not clamped, 11 clamped.
    uint32_t flags = saturated < 0 ? 0 : saturated ? 0xc0000000u : 0x40000000u;
    PRELUDE_PID_REG(7) = flags | (duty_bp << 16) | feedback_mv;
    PRELUDE_PID_REG(8) = p->seq;
#else
    (void)p; (void)feedback_mv; (void)duty_bp; (void)saturated;
#endif
}

static inline void pid_publish(const volatile prelude_pid *p, uint32_t feedback_mv, uint32_t duty_bp) {
    pid_publish_status(p, feedback_mv, duty_bp, -1);
}
#endif
