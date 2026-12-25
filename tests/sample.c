/* A small program with known answers, compiled by check.sh to prove both engines work on this Mac. */
#include <stdio.h>
#include <stdlib.h>

__attribute__((noinline)) int late_fee_cents(int days_late, int balance_cents) {
    if (days_late <= 30) return 0;
    int fee = balance_cents * 7 / 1000;
    return fee < 2500 ? 2500 : fee;
}

__attribute__((noinline)) const char *order_state(int code) {
    switch (code) {
        case 0: return "entered";
        case 1: return "approved";
        case 2: return "picked";
        case 3: return "shipped";
        case 4: return "invoiced";
        case 7: return "cancelled by office";
        default: return "unknown state";
    }
}

int main(int argc, char **argv) {
    int days = argc > 1 ? atoi(argv[1]) : 45, cents = argc > 2 ? atoi(argv[2]) : 1000000;
    printf("fee %d, %s\n", late_fee_cents(days, cents), order_state(days % 9));
    return 0;
}
