import java.io.DataInputStream;
import java.lang.reflect.Method;
import java.net.URLClassLoader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.jar.JarFile;

// Launched in source mode; only non-secret paths and alias are command arguments.
public class ExternalHapSign {
  public static void main(String[] args) throws Exception {
    if (args.length != 8) throw new IllegalArgumentException();
    String expected = "com.ohos.hapsigntool.HapSignTool";
    try (JarFile jar = new JarFile(args[0])) {
      if (jar.getManifest() == null || !expected.equals(jar.getManifest().getMainAttributes().getValue("Main-Class"))) throw new IllegalStateException();
    }
    DataInputStream in = new DataInputStream(System.in);
    byte[] store = readSecret(in), key = readSecret(in);
    try (URLClassLoader loader = new URLClassLoader(new java.net.URL[]{Path.of(args[0]).toUri().toURL()}, ClassLoader.getSystemClassLoader())) {
      Method main = Class.forName(expected, true, loader).getMethod("main", String[].class);
      String[] command = {"sign-app", "-mode", "localSign", "-inForm", "zip", "-profileSigned", "1",
        "-inFile", args[1], "-outFile", args[2], "-keyAlias", args[3], "-keystoreFile", args[4],
        "-profileFile", args[5], "-appCertFile", args[6], "-signAlg", args[7],
        "-keystorePwd", new String(store, StandardCharsets.UTF_8), "-keyPwd", new String(key, StandardCharsets.UTF_8)};
      main.invoke(null, (Object)command);
      Arrays.fill(command, null);
    } finally { Arrays.fill(store, (byte)0); Arrays.fill(key, (byte)0); }
  }
  private static byte[] readSecret(DataInputStream in) throws Exception {
    int size = in.readInt();
    if (size < 1 || size > 4096) throw new IllegalArgumentException();
    byte[] data = new byte[size]; in.readFully(data); return data;
  }
}
