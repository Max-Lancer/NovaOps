package com.novaops.backend.agent.service;

import java.io.File;
import java.io.IOException;
import java.io.OutputStream;
import java.net.URISyntaxException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.DigestOutputStream;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Comparator;
import java.util.HexFormat;
import java.util.regex.Pattern;
import org.springframework.boot.system.ApplicationHome;

final class RagBuildIdentity {
  private static final String CURRENT = readCurrent();

  private RagBuildIdentity() {}

  static String current() {
    return CURRENT;
  }

  private static String readCurrent() {
    try {
      File source = new ApplicationHome(RagAuditSettings.class).getSource();
      Path artifact = source == null
          ? Path.of(RagAuditSettings.class.getProtectionDomain().getCodeSource().getLocation().toURI())
          : source.toPath();
      if (Files.isRegularFile(artifact)) {
        return HexFormat.of().formatHex(fileDigest(artifact));
      }
      MessageDigest digest = sha256();
      digest.update(HexFormat.of().parseHex(directoryFingerprint(artifact)));
      String[] classpath = System.getProperty("java.class.path", "").split(Pattern.quote(File.pathSeparator));
      for (String entry : classpath) {
        if (entry.toLowerCase(java.util.Locale.ROOT).endsWith(".jar")) {
          digest.update(fileDigest(Path.of(entry)));
        }
      }
      return HexFormat.of().formatHex(digest.digest());
    } catch (IOException | URISyntaxException | RuntimeException ex) {
      // An unverifiable build can still serve chat and single-run evaluations.
      return null;
    }
  }

  static String directoryFingerprint(Path root) throws IOException {
    MessageDigest digest = sha256();
    try (var paths = Files.walk(root)) {
      for (Path file : paths.filter(Files::isRegularFile)
          .sorted(Comparator.comparing(path -> relativePath(root, path))).toList()) {
        digest.update(relativePath(root, file).getBytes(StandardCharsets.UTF_8));
        digest.update((byte) 0);
        digest.update(fileDigest(file));
      }
    }
    return HexFormat.of().formatHex(digest.digest());
  }

  private static String relativePath(Path root, Path file) {
    return root.relativize(file).toString().replace(File.separatorChar, '/');
  }

  private static byte[] fileDigest(Path path) throws IOException {
    MessageDigest digest = sha256();
    try (var source = Files.newInputStream(path);
         var output = new DigestOutputStream(OutputStream.nullOutputStream(), digest)) {
      source.transferTo(output);
    }
    return digest.digest();
  }

  static String textFingerprint(String value) {
    return HexFormat.of().formatHex(sha256().digest(value.getBytes(StandardCharsets.UTF_8)));
  }

  private static MessageDigest sha256() {
    try {
      return MessageDigest.getInstance("SHA-256");
    } catch (NoSuchAlgorithmException ex) {
      throw new IllegalStateException("SHA-256 unavailable", ex);
    }
  }
}
