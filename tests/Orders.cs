// A small .NET Framework program with known answers, compiled by check.sh.
using System.Windows.Forms;

namespace Shop.Billing
{
    public class LateFees : Form
    {
        private readonly int graceDays = 30;

        public int FeeCents(int daysLate, int balanceCents)
        {
            if (daysLate <= graceDays) return 0;
            int fee = balanceCents * 7 / 1000;
            return fee < 2500 ? 2500 : fee;
        }

        public void Refuse(int days)
        {
            if (days < 0) MessageBox.Show("Days late cannot be negative", "Billing");
        }
    }
}
