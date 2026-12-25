using System.Runtime.CompilerServices;
using PbdViewer.Uitils.PbClass;

namespace PbdViewer.Uitils.PCode
{
	internal class PCodeParser110 : PCodeParser105
	{
		[CompilerGenerated]
		private readonly byte[] _003CPCodeLenArray_003Ek__BackingField = new byte[583]
		{
			0, 1, 1, 1, 1, 0, 0, 0, 0, 0,
			1, 3, 3, 1, 3, 3, 4, 0, 1, 5,
			0, 3, 0, 3, 3, 0, 4, 3, 5, 4,
			1, 1, 2, 0, 0, 0, 0, 0, 0, 1,
			0, 3, 2, 3, 4, 2, 3, 1, 1, 1,
			1, 1, 2, 2, 2, 2, 2, 2, 2, 2,
			1, 2, 1, 1, 1, 1, 1, 1, 1, 1,
			1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
			1, 1, 1, 0, 0, 0, 0, 0, 0, 0,
			0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
			0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
			0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
			0, 0, 0, 0, 0, 0, 0, 1, 1, 1,
			1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
			1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
			1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
			1, 1, 2, 1, 2, 1, 0, 0, 0, 0,
			0, 0, 0, 2, 0, 2, 2, 2, 2, 0,
			0, 0, 0, 0, 0, 0, 0, 0, 0, 2,
			0, 2, 2, 2, 2, 0, 0, 0, 0, 0,
			0, 0, 0, 0, 0, 2, 2, 2, 2, 0,
			0, 0, 0, 0, 0, 0, 0, 2, 2, 2,
			2, 0, 0, 0, 0, 0, 0, 0, 0, 2,
			2, 2, 2, 0, 0, 0, 0, 0, 0, 0,
			0, 2, 2, 2, 2, 0, 2, 2, 2, 2,
			2, 2, 2, 2, 2, 2, 2, 2, 2, 2,
			2, 2, 2, 2, 2, 2, 2, 2, 2, 2,
			2, 2, 2, 2, 2, 2, 2, 2, 2, 2,
			2, 1, 0, 0, 0, 1, 1, 1, 1, 1,
			1, 0, 0, 0, 0, 0, 0, 0, 0, 0,
			1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
			1, 1, 1, 1, 1, 1, 1, 1, 1, 0,
			0, 1, 1, 0, 0, 0, 0, 3, 3, 2,
			2, 3, 3, 4, 4, 1, 1, 1, 1, 1,
			1, 1, 1, 1, 1, 2, 1, 1, 1, 1,
			1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
			1, 2, 2, 1, 1, 2, 3, 2, 3, 4,
			1, 1, 1, 1, 1, 0, 0, 0, 0, 0,
			0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
			1, 0, 0, 0, 0, 0, 1, 2, 0, 0,
			0, 0, 0, 0, 1, 1, 1, 1, 0, 1,
			1, 0, 0, 1, 0, 0, 0, 0, 0, 0,
			1, 0, 1, 1, 1, 1, 1, 5, 1, 4,
			1, 0, 2, 3, 3, 5, 3, 5, 1, 4,
			2, 2, 2, 2, 2, 3, 3, 3, 3, 0,
			3, 0, 2, 2, 2, 3, 1, 1, 4, 3,
			1, 1, 1, 0, 0, 2, 1, 0, 0, 0,
			0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
			0, 0, 0, 0, 0, 2, 0, 0, 0, 1,
			0, 1, 1, 1, 1, 1, 1, 1, 1, 1,
			1, 1, 1, 1, 1, 0, 0, 0, 0, 0,
			0, 2, 1, 1, 1, 1, 1, 1, 1, 2,
			2, 2, 2, 2, 1, 0, 0, 0, 0, 0,
			0, 0, 0, 0, 0, 0, 3, 2, 3, 4,
			3, 1, 1, 0, 1, 1, 0, 1, 1, 1,
			1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
			1, 1, 1, 1, 1, 0, 0, 0, 0, 0,
			0, 2, 2, 1, 2, 2, 2, 0, 0, 0,
			0, 0, 0
		};

		protected override byte[] PCodeLenArray
		{
			[CompilerGenerated]
			get
			{
				return _003CPCodeLenArray_003Ek__BackingField;
			}
		}

		// Instructions 12.5 added for 64-bit types: conversions, and one comparison. Worked out from programs whose
		// original source is public: with these, their functions decode to the last byte and read like the source.
		protected override byte OnGetPCodeLen(ushort pcode)
		{
			switch (pcode)
			{
			case 0x247: case 0x263: return 0;
			case 0x249: case 0x24A: case 0x253: case 0x254: case 0x25E: return 1;
			default: return base.OnGetPCodeLen(pcode);
			}
		}

		protected override bool OnParsePcode(int pCodeOp, CodeLine codeLine)
		{
			switch (pCodeOp)
			{
			case 0x247: case 0x249: case 0x24A: case 0x253: case 0x254: case 0x25E:
				Cast();
				return true;
			case 0x263:
				OperateStack(">");
				return true;
			}
			if (pCodeOp <= 408)
			{
				return base.OnParsePcode(pCodeOp, codeLine);
			}
			if (pCodeOp <= 416)
			{
				return base.OnParsePcode(pCodeOp + 1, codeLine);
			}
			if (pCodeOp <= 419)
			{
				return base.OnParsePcode(pCodeOp + 2, codeLine);
			}
			return base.OnParsePcode(pCodeOp + 3, codeLine);
		}

		public PCodeParser110(PbFunction pbFunction)
			: base(pbFunction)
		{
		}
	}
}
