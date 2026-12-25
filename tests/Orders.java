// A small Java program with known answers, compiled by check.sh.
package shop.billing;

public class Orders {
    private final int graceDays = 30;

    public int feeCents(int daysLate, int balanceCents) {
        if (daysLate <= graceDays) return 0;
        int fee = balanceCents * 7 / 1000;
        return fee < 2500 ? 2500 : fee;
    }

    public void refuse(int days) {
        if (days < 0) throw new IllegalArgumentException("Days late cannot be negative");
    }
}
