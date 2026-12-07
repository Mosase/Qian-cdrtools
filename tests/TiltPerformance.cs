using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Reflection;
using CdrTools;
// P1-2 回归：不依赖真实 CDR/COM，用普通托管对象（dynamic 绑定不要求 COM）直接反射调用
// Bridge.DetectTilt，验证三条优化确实生效：
//   1) 段数上限——最坏情况下（每个对象成千上万条曲线段）也不会失控遍历。
//   2) 短路——RotationAngle 已经明显非零时，完全不触碰 DisplayCurve.Segments。
//   3) 缓存——同一个 Bridge 实例内，同一 StaticID 第二次命中缓存，不重新遍历。
// 端到端「2000 个真实 COM 曲线对象 3 秒内返回」的验收需要真实安装的 CorelDRAW
// （见 tests/RealGeometrySmoke.cs 的运行方式），这台机器没有，做不到；这里改为对
// DetectTilt 算法本身做可重复的微基准，覆盖同样的复杂度来源。
class FakeNode { public double PositionX, PositionY; }
class FakeSegment { public int Type; public FakeNode StartNode = new FakeNode(); public FakeNode EndNode = new FakeNode(); }
class CountingSegments : IEnumerable {
  public int AccessCount;
  public bool ForbidAccess;
  List<FakeSegment> items;
  public CountingSegments(List<FakeSegment> items) { this.items = items; }
  public IEnumerator GetEnumerator() {
    if (ForbidAccess) throw new Exception("must not enumerate DisplayCurve.Segments here");
    foreach (var item in items) { AccessCount++; yield return item; }
  }
}
class FakeCurve { public CountingSegments Segments; }
class FakeShape {
  public int Type;
  public double RotationAngle;
  public string StaticID;
  public FakeCurve DisplayCurve;
}
// 第六轮 Z1：带变换矩阵的对象。CDR 的 IVGShape.GetMatrix 是
//   GetMatrix(ref d11, ref d12, ref d21, ref d22, ref tx, ref ty)
// （本机反射 native/lib/VGCore.Interop.dll 确认过）。这里照抄它的签名。
class FakeMatrixShape {
  public int Type;
  public double RotationAngle;
  public string StaticID;
  public double D11 = 1, D12 = 0, D21 = 0, D22 = 1;
  public bool Asked;
  // CDR 里正角度是逆时针，对应的矩阵是 [cos, sin; -sin, cos]。
  public static FakeMatrixShape Rotated(double degrees, int type, string id) {
    double r = degrees * Math.PI / 180;
    return new FakeMatrixShape { Type = type, StaticID = id, RotationAngle = 0,
      D11 = Math.Cos(r), D12 = Math.Sin(r), D21 = -Math.Sin(r), D22 = Math.Cos(r) };
  }
  public void GetMatrix(ref double d11, ref double d12, ref double d21, ref double d22, ref double tx, ref double ty) {
    Asked = true; d11 = D11; d12 = D12; d21 = D21; d22 = D22; tx = 0; ty = 0;
  }
}
// 第六轮 AB：能被转动的假对象。Rotate() 是相对旋转，转完自己把 RotationAngle 更新掉，
// 这样"再转一次"这种幂等性才测得出来。
class FakeRotatable {
  public int Type = 6;
  public double RotationAngle;
  public string StaticID;
  public readonly List<double> Rotations = new List<double>();
  public void Rotate(double angle) { Rotations.Add(angle); RotationAngle += angle; }
}
class TiltPerformance {
  static void Check(bool ok, string msg) { if (!ok) throw new Exception("FAIL: " + msg); Console.WriteLine("PASS " + msg); }
  static double FoldTest(double value) { value = ((value % 360.0) + 360.0) % 360.0; if (value > 180.0) value -= 360.0; return value; }
  static int Main() {
    try {
      var bridgeType = typeof(Bridge);
      var method = bridgeType.GetMethod("DetectTilt", BindingFlags.NonPublic | BindingFlags.Instance);
      object bridge = Activator.CreateInstance(bridgeType);
      Func<dynamic, double> detect = s => (double)method.Invoke(bridge, new object[] { s, 0 });

      // 场景 A：每个对象 5000 段的最坏情况，2000 个对象必须在合理时间内跑完，且每个
      // 对象最多只访问前 512 段（段数上限：4000 -> 512）。
      var segs = new List<FakeSegment>();
      for (int i = 0; i < 5000; i++) {
        double angle = i * 0.001;
        segs.Add(new FakeSegment {
          Type = 0,
          StartNode = new FakeNode { PositionX = Math.Cos(angle) * i, PositionY = Math.Sin(angle) * i },
          EndNode = new FakeNode { PositionX = Math.Cos(angle) * (i + 1), PositionY = Math.Sin(angle) * (i + 1) },
        });
      }
      var sw = Stopwatch.StartNew();
      int maxAccess = 0;
      for (int n = 0; n < 2000; n++) {
        var counting = new CountingSegments(segs);
        dynamic shape = new FakeShape { Type = 1, RotationAngle = 0, StaticID = "curve-" + n, DisplayCurve = new FakeCurve { Segments = counting } };
        detect(shape);
        if (counting.AccessCount > maxAccess) maxAccess = counting.AccessCount;
      }
      sw.Stop();
      // foreach must pull one more element than it processes to learn there IS a next
      // one before the break fires — 513 enumerated for a 512 cap is exact, not a bug.
      // The real assertion is "nowhere near the old 4000 cap".
      Check(maxAccess <= 513, "DetectTilt must stop at essentially the 512-segment cap, got " + maxAccess);
      Check(sw.ElapsedMilliseconds < 3000, "2000 curve objects (5000 segments each) must resolve tilt in under 3s, took " + sw.ElapsedMilliseconds + "ms");
      Console.WriteLine("PERF 2000 objects x 5000 segments in " + sw.ElapsedMilliseconds + "ms");

      // 场景 B：一旦 RotationAngle 明显非零，必须直接采用它，完全不遍历曲线节点
      // （此前这条短路只对群组 Type==7 生效，普通曲线/多边形没有）。
      var forbidden = new CountingSegments(segs) { ForbidAccess = true };
      dynamic rotated = new FakeShape { Type = 1, RotationAngle = 10.0, StaticID = "rotated-shape", DisplayCurve = new FakeCurve { Segments = forbidden } };
      double rotatedResult = detect(rotated); // throws (and fails the whole test) if it touches Segments
      Check(Math.Abs(rotatedResult - 10.0) < 0.001, "a non-trivial RotationAngle must be trusted as-is, got " + rotatedResult);

      // 场景 C：同一个 Bridge 实例内，同一 StaticID 第二次必须命中缓存，不重新遍历。
      var cached = new CountingSegments(segs);
      dynamic first = new FakeShape { Type = 1, RotationAngle = 0, StaticID = "same-id", DisplayCurve = new FakeCurve { Segments = cached } };
      double firstResult = detect(first);
      Check(cached.AccessCount > 0, "sanity check: the first call must actually walk segments to compute the real tilt");
      var forbiddenAgain = new CountingSegments(segs) { ForbidAccess = true };
      dynamic second = new FakeShape { Type = 1, RotationAngle = 0, StaticID = "same-id", DisplayCurve = new FakeCurve { Segments = forbiddenAgain } };
      double secondResult = detect(second); // throws if the cache did not short-circuit before touching Segments
      Check(Math.Abs(secondResult - firstResult) < 1e-9, "same StaticID must return the cached angle on the second call");
      Console.WriteLine("PASS same-document repeat lookups hit the tilt cache instead of re-walking curve nodes");

      // 场景 D（第六轮 Z1）：文本被 CDR 重置了 RotationAngle，但矩阵里还留着真实倾斜。
      // 这正是用户反馈"旋转入框角度差得大就会错"的那一步：源文本的角读成 0，入框算出来
      // 的相对旋转量就少了它自己的那一份。
      dynamic tiltedText = FakeMatrixShape.Rotated(-20, 6, "text-tilted");
      double textAngle = detect(tiltedText);
      Check(Math.Abs(textAngle - (-20)) < 0.01, "倾斜文本（Type 6，RotationAngle 被重置为 0）必须从矩阵里读回 -20°，实得 " + textAngle);

      // 场景 E：符号自检。CDR 的矩阵约定不能靠猜——同一个对象，RotationAngle 明确非零
      // 时两条路必须给出同一个角度，否则就是 atan2 的参数顺序或符号反了。
      var signCheck = FakeMatrixShape.Rotated(25, 3, "sign-check");
      signCheck.RotationAngle = 25;
      double recorded = detect(signCheck);
      var matrixOnly = FakeMatrixShape.Rotated(25, 3, "sign-check-matrix");
      double fromMatrix = detect(matrixOnly);
      Check(Math.Abs(recorded - fromMatrix) < 0.01, "矩阵算出的角必须和 RotationAngle 一致（25°），实得记录 " + recorded + " / 矩阵 " + fromMatrix);

      // 场景 F：镜像对象。行列式为负时从矩阵里抽出来的是 180°，那不是视觉上的倾斜——
      // 必须落回老逻辑，而不是把一个水平镜像的对象当成转了 180°。
      dynamic mirrored = new FakeMatrixShape { Type = 6, StaticID = "mirrored", RotationAngle = 0, D11 = -1, D12 = 0, D21 = 0, D22 = 1 };
      double mirroredAngle = detect(mirrored);
      Check(Math.Abs(mirroredAngle) < 0.01, "水平镜像不是旋转，必须仍然是 0°，实得 " + mirroredAngle);

      // 场景 G：矩阵是单位阵（对象没被变换过，只是节点画歪了）——必须还是走节点遍历，
      // Z1 不能把老路挡掉。
      var walked = new CountingSegments(segs);
      dynamic identity = new FakeShape { Type = 1, RotationAngle = 0, StaticID = "identity-walk", DisplayCurve = new FakeCurve { Segments = walked } };
      detect(identity);
      Check(walked.AccessCount > 0, "矩阵是单位阵时必须仍然遍历节点去量真实倾斜");

      // 场景 H（第六轮 AB）：RotateTo 转到**绝对**角度。用户反馈"入框有时候正确有时候
      // 失败"，根因是 JS 侧算好的相对旋转量会过期（记录之后对象被转过——用户自己转的，
      // 或者上一次入框就是这个操作转的）。现在 JS 只说"要转到多少度"，差值由 native 在
      // 执行的那一刻按实时角度算。
      var rotateTo = bridgeType.GetMethod("RotateTo", BindingFlags.NonPublic | BindingFlags.Instance);
      var turn = new FakeRotatable { RotationAngle = 20, StaticID = "rotate-to" };
      rotateTo.Invoke(bridge, new object[] { turn, 35.0 });
      Check(turn.Rotations.Count == 1 && Math.Abs(turn.Rotations[0] - 15) < 0.01, "20° 转到 35° 应该只转 +15°，实得 " + String.Join(",", turn.Rotations.ConvertAll(x => x.ToString()).ToArray()));
      Check(Math.Abs(turn.RotationAngle - 35) < 0.01, "转完必须正好落在 35°，实得 " + turn.RotationAngle);
      // 幂等：同一批对象连着跑两次，第二次不该再动它。原来的相对量做不到这一点——
      // 第二次会在已经转好的角度上再转一次同样的差值。
      rotateTo.Invoke(bridge, new object[] { turn, 35.0 });
      Check(turn.Rotations.Count == 1, "已经在目标角度上了就不该再转，实得 " + turn.Rotations.Count + " 次");

      // 用户那两张截图里的真实数字：文字 328.6°、框 345.722°。
      var real = new FakeRotatable { RotationAngle = 328.6, StaticID = "user-case" };
      // 345.722 归一化到 (-180,180] 就是 -14.278。
      rotateTo.Invoke(bridge, new object[] { real, -14.278 });
      Check(Math.Abs(FoldTest(real.RotationAngle) - (-14.278)) < 0.01, "328.6° 的文字要落在框的 345.722°（即 -14.278°）上，实得 " + real.RotationAngle);
      return 0;
    } catch (Exception e) { Console.Error.WriteLine(e); return 1; }
  }
}
