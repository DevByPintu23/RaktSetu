from flask import Flask, render_template
from backend.admin_panel import admin_bp
from backend.blood_stock import stock_bp
from backend.config import UI_DIR
from backend.database import close_db, init_db
from backend.emergency_requests import req_bp
from backend.login_register import auth_bp

app = Flask(
    __name__,
    template_folder=str(UI_DIR),
    static_folder=str(UI_DIR),
    static_url_path="/ui",
)

app.teardown_appcontext(close_db)
app.register_blueprint(auth_bp)
app.register_blueprint(stock_bp)
app.register_blueprint(req_bp)
app.register_blueprint(admin_bp)


@app.get("/")
def home():
    return render_template("home.html")


if __name__ == "__main__":
    init_db()
    app.run(debug=True, port=5000)