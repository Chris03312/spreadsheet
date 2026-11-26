package com.callcenter.gateway;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Minimal HTTP/1.1 server for the gateway API: one request per connection,
 * small JSON bodies. Enough for the PC server on the office network.
 */
final class HttpServer {
    interface Handler { Response handle(Request request) throws Exception; }

    static final class Request {
        String method;
        String path;
        final Map<String, String> headers = new HashMap<>();
        byte[] body = new byte[0];

        String bodyText() { return new String(body, StandardCharsets.UTF_8); }
        String header(String name) { return headers.get(name.toLowerCase(Locale.US)); }
    }

    static final class Response {
        final int status;
        final String body;
        final Map<String, String> headers = new HashMap<>();

        Response(int status, String body) {
            this.status = status;
            this.body = body;
        }

        static Response json(int status, String json) { return new Response(status, json); }
        static Response empty(int status) { return new Response(status, null); }
        static Response message(int status, String message) {
            return new Response(status, "{\"message\":" + org.json.JSONObject.quote(message) + "}");
        }
    }

    private static final int MAX_BODY = 1024 * 1024;

    private final int port;
    private final Handler handler;
    private ServerSocket socket;
    private ExecutorService pool;

    HttpServer(int port, Handler handler) {
        this.port = port;
        this.handler = handler;
    }

    void start() throws IOException {
        socket = new ServerSocket();
        socket.setReuseAddress(true);
        socket.bind(new InetSocketAddress(port));
        pool = Executors.newCachedThreadPool();
        Thread accept = new Thread(this::acceptLoop, "gateway-http");
        accept.setDaemon(true);
        accept.start();
    }

    void stop() {
        try {
            if (socket != null) socket.close();
        } catch (IOException ignored) {
            // closing anyway
        }
        if (pool != null) pool.shutdownNow();
    }

    private void acceptLoop() {
        while (socket != null && !socket.isClosed()) {
            try {
                final Socket client = socket.accept();
                pool.execute(() -> serve(client));
            } catch (IOException e) {
                if (socket.isClosed()) return;
            }
        }
    }

    private void serve(Socket client) {
        try (Socket s = client) {
            s.setSoTimeout(15000);
            InputStream in = new BufferedInputStream(s.getInputStream());
            Response response;
            Request request = null;
            try {
                request = read(in);
                response = request == null ? Response.message(400, "Bad request") : handler.handle(request);
            } catch (Exception e) {
                GatewayLog.add("API error: " + e.getMessage());
                response = Response.message(500, "Gateway error: " + e.getMessage());
            }
            write(s.getOutputStream(), response);
        } catch (IOException ignored) {
            // client went away
        }
    }

    private static Request read(InputStream in) throws IOException {
        String requestLine = readLine(in);
        if (requestLine == null) return null;
        String[] parts = requestLine.split(" ");
        if (parts.length < 2) return null;
        Request r = new Request();
        r.method = parts[0].toUpperCase(Locale.US);
        String target = parts[1];
        int q = target.indexOf('?');
        r.path = q >= 0 ? target.substring(0, q) : target;
        String line;
        while ((line = readLine(in)) != null && !line.isEmpty()) {
            int colon = line.indexOf(':');
            if (colon > 0) {
                r.headers.put(line.substring(0, colon).trim().toLowerCase(Locale.US), line.substring(colon + 1).trim());
            }
        }
        String length = r.header("content-length");
        if (length != null) {
            int n = Integer.parseInt(length.trim());
            if (n < 0 || n > MAX_BODY) return null;
            byte[] body = new byte[n];
            int read = 0;
            while (read < n) {
                int c = in.read(body, read, n - read);
                if (c < 0) break;
                read += c;
            }
            r.body = body;
        }
        return r;
    }

    private static String readLine(InputStream in) throws IOException {
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        int c;
        while ((c = in.read()) != -1) {
            if (c == '\n') break;
            if (c != '\r') buf.write(c);
            if (buf.size() > 8192) throw new IOException("Header too long");
        }
        if (c == -1 && buf.size() == 0) return null;
        return buf.toString("ISO-8859-1");
    }

    private static void write(OutputStream out, Response r) throws IOException {
        byte[] body = r.body == null ? new byte[0] : r.body.getBytes(StandardCharsets.UTF_8);
        StringBuilder head = new StringBuilder();
        head.append("HTTP/1.1 ").append(r.status).append(' ').append(reason(r.status)).append("\r\n");
        if (r.body != null) head.append("Content-Type: application/json; charset=utf-8\r\n");
        head.append("Content-Length: ").append(body.length).append("\r\n");
        head.append("Connection: close\r\n");
        for (Map.Entry<String, String> h : r.headers.entrySet()) {
            head.append(h.getKey()).append(": ").append(h.getValue()).append("\r\n");
        }
        head.append("\r\n");
        out.write(head.toString().getBytes(StandardCharsets.ISO_8859_1));
        out.write(body);
        out.flush();
    }

    private static String reason(int status) {
        switch (status) {
            case 200: return "OK";
            case 201: return "Created";
            case 204: return "No Content";
            case 400: return "Bad Request";
            case 401: return "Unauthorized";
            case 404: return "Not Found";
            case 405: return "Method Not Allowed";
            case 409: return "Conflict";
            default: return status >= 500 ? "Server Error" : "Status";
        }
    }
}
