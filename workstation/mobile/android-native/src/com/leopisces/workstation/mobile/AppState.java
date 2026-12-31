package com.leopisces.workstation.mobile;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/** 全局状态（会话 / 任务 / 项目 / 任务配置 / 远程访问 / 连接）。 */
final class AppState {
    String baseUrl = "";
    String token = "";
    boolean connected = false;
    String connError = "";

    final List<JSONObject> sessions = new ArrayList<>();
    int sessionTotal = 0;
    int sessionCursor = 0;
    boolean sessionFetching = false;

    final List<JSONObject> tasks = new ArrayList<>();
    JSONObject taskCounts = new JSONObject();
    int taskTotal = 0;
    int taskCursor = 0;
    boolean taskFetching = false;
    int taskMax = 9;
    boolean autoRun = false;
    long autoRunIntervalMs = 300000L;
    String autoRunNextAt = "";
    String autoRunLastAt = "";

    JSONArray projects = new JSONArray();
    String workspaceRoot = "";

    JSONObject remote = new JSONObject();
    String pairingStatus = "";

    /** 上一次看到各任务状态（用于提示 待验收 / 需人工 / 失败 变化） */
    final Map<String, String> prevTaskStatus = new HashMap<>();
    boolean taskBaselineLoaded = false;

    void resetData() {
        sessions.clear();
        sessionTotal = 0;
        sessionCursor = 0;
        sessionFetching = false;
        tasks.clear();
        taskTotal = 0;
        taskCursor = 0;
        taskFetching = false;
        projects = new JSONArray();
        workspaceRoot = "";
        remote = new JSONObject();
        prevTaskStatus.clear();
        taskBaselineLoaded = false;
    }

    JSONObject sessionById(String id) {
        if (id == null) return null;
        for (JSONObject s : sessions) {
            if (id.equals(s.optString("id"))) return s;
        }
        return null;
    }

    JSONObject taskById(String id) {
        if (id == null) return null;
        for (JSONObject t : tasks) {
            if (id.equals(t.optString("id"))) return t;
        }
        return null;
    }

    JSONObject taskBySession(String sessionId) {
        if (sessionId == null) return null;
        for (JSONObject t : tasks) {
            if (sessionId.equals(t.optString("sessionId"))) return t;
        }
        return null;
    }

    int count(String key) {
        return taskCounts == null ? 0 : taskCounts.optInt(key, 0);
    }

    void upsertTask(JSONObject t) {
        if (t == null) return;
        String id = t.optString("id");
        if (id.isEmpty()) return;
        for (int i = 0; i < tasks.size(); i++) {
            if (id.equals(tasks.get(i).optString("id"))) {
                tasks.set(i, t);
                return;
            }
        }
        tasks.add(t);
    }

    /** 新会话插到列表最前（与服务端列表按最新排序一致，Fork/新建后一眼能看到）。返回是否新增。 */
    boolean upsertSessionNewest(JSONObject s) {
        if (s == null) return false;
        String id = s.optString("id");
        if (id.isEmpty()) return false;
        for (int i = 0; i < sessions.size(); i++) {
            if (id.equals(sessions.get(i).optString("id"))) {
                sessions.set(i, s);
                return false;
            }
        }
        sessions.add(0, s);
        return true;
    }

    void upsertSession(JSONObject s) {
        if (s == null) return;
        String id = s.optString("id");
        if (id.isEmpty()) return;
        for (int i = 0; i < sessions.size(); i++) {
            if (id.equals(sessions.get(i).optString("id"))) {
                sessions.set(i, s);
                return;
            }
        }
        sessions.add(s);
    }

    static String str(JSONObject o, String key) {
        if (o == null) return "";
        String v = o.optString(key, "");
        return v == null || v.equals("null") ? "" : v;
    }
}
