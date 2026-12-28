fn main() {
    let dist = std::path::Path::new("../../web/dist");
    let _ = std::fs::create_dir_all(dist);
    let index = dist.join("index.html");
    if !index.exists() {
        let placeholder = "<!doctype html><html><head><meta charset=\"utf-8\"><title>Aliyun Meta MCP Console</title></head><body style=\"font-family:sans-serif;padding:40px\"><h2>前端静态资源尚未构建</h2><p>请在仓库根目录执行：</p><pre>cd web && npm install && npm run build</pre><p>开发模式下也可启动 Vite (npm run dev) 通过 5173 端口访问热更新前端。</p></body></html>";
        std::fs::write(&index, placeholder).unwrap();
    }
    println!("cargo:rerun-if-changed=../../web/dist");
}