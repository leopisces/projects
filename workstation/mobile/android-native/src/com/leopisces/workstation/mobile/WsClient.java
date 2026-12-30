package com.leopisces.workstation.mobile;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;

import java.util.concurrent.TimeUnit;

/** OkHttp WebSocket 封装：连接 / 收发 JSON / 断开原因（401 视为需要重新登录）。 */
final class WsClient {
    interface Listener {
        void onOpen();
        void onMessage(String text);
        void onClosed(boolean authFailed, String reason);
    }

    private final OkHttpClient client;
    private WebSocket socket;
    private Listener listener;
    private boolean manualClose = false;
    private boolean authFailed = false;

    WsClient() {
        client = new OkHttpClient.Builder()
                .connectTimeout(10, TimeUnit.SECONDS)
                .readTimeout(0, TimeUnit.MILLISECONDS)
                .pingInterval(20, TimeUnit.SECONDS)
                .retryOnConnectionFailure(true)
                .build();
    }

    void connect(String baseUrl, String token, Listener l) {
        close();
        listener = l;
        manualClose = false;
        authFailed = false;
        String url = Api.wsBase(baseUrl) + "/ws?token=" + Api.enc(token);
        Request req = new Request.Builder().url(url).build();
        socket = client.newWebSocket(req, new WebSocketListener() {
            @Override
            public void onOpen(WebSocket webSocket, Response response) {
                if (webSocket != socket) return;
                if (listener != null) listener.onOpen();
            }

            @Override
            public void onMessage(WebSocket webSocket, String text) {
                if (webSocket != socket) return;
                if (listener != null) listener.onMessage(text);
            }

            @Override
            public void onClosing(WebSocket webSocket, int code, String reason) {
                try {
                    webSocket.close(1000, null);
                } catch (Exception ignored) {}
            }

            @Override
            public void onClosed(WebSocket webSocket, int code, String reason) {
                if (webSocket != socket) return;
                socket = null;
                if (manualClose) return;
                if (listener != null) listener.onClosed(authFailed, reason == null ? "" : reason);
            }

            @Override
            public void onFailure(WebSocket webSocket, Throwable t, Response response) {
                if (webSocket != socket) return;
                socket = null;
                int code = response != null ? response.code() : 0;
                if (code == 401 || code == 403) authFailed = true;
                if (manualClose) return;
                String reason = code > 0 ? ("HTTP " + code) : (t == null ? "网络错误" : String.valueOf(t.getMessage()));
                if (listener != null) listener.onClosed(authFailed, reason);
            }
        });
    }

    boolean send(String json) {
        WebSocket s = socket;
        if (s == null) return false;
        try {
            return s.send(json);
        } catch (Exception e) {
            return false;
        }
    }

    boolean isConnected() {
        return socket != null;
    }

    void close() {
        manualClose = true;
        WebSocket s = socket;
        socket = null;
        if (s != null) {
            try {
                s.close(1000, "bye");
            } catch (Exception ignored) {}
        }
    }
}
