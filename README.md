# Bài Tập Lớn MI4064 — Phân Loại Điểm Tín Dụng (Credit Score Classification)

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/ngxk24/hustbank-credit-score-ai)

- **Mã đề tài**: `1` — **Credit score** (Nhóm bài toán: **Phân lớp đa lớp**)
- **Quy mô nhóm**: **Nhóm 02 người** (bám sát 25 đầu mục trong `Checklist_KHDLUD_v1.xlsx`, sheet `Nhóm 02 người`)
- **Triển khai 24/7 (Cloud Docker)**: Hỗ trợ deploy 1-click lên Render.com qua `render.yaml` & `Dockerfile` (dùng `xgboost-cpu` gọn nhẹ cho gói Free 512 MB RAM).

---

## 1. Cấu trúc dự án

```text
BTL  KHDL/
├── archive/                                    # Nguồn 1: Kaggle train.csv (100k) & test.csv (50k)
├── external_data/                              # Nguồn 2 & 3 + Bộ quy tắc & mẫu đánh nhãn
│   ├── bls_occupation_benchmarks.csv           # Lương chuẩn 15 ngành nghề (BLS OEWS May 2023)
│   ├── macro_monthly_fred_2022.csv             # Tỷ lệ thất nghiệp & lãi suất Fed 2022 (FRED)
│   ├── test_labeling_template_200.csv          # 200 hồ sơ chưa nhãn trích từ test.csv cho 2 thành viên đánh nhãn
│   └── DATA_SOURCES_AND_LABELING_GUIDELINE.md  # Mô tả đa nguồn + Quy chuẩn đánh nhãn FICO 5 trụ cột
├── src/
│   ├── data_cleaning.py                        # Làm sạch chống Data Leakage, khôi phục theo Customer_ID & Feature Engineering
│   ├── eda_and_stats.py                        # Kiểm toán dữ liệu bẩn, thống kê mô tả & xuất 6 biểu đồ EDA (300 dpi)
│   ├── labeling_audit.py                       # Kiểm toán chuyển đổi nhãn, Cohen's Kappa quy tắc FICO & chấm đồng thuận 2 người
│   ├── train_15_models.py                      # Huấn luyện 15 mô hình, 5-Fold Group CV, so sánh 3 chiến lược chia tập & điền Checklist Excel
│   └── error_and_shap.py                       # Phân tích lỗi định lượng, biểu đồ ROC/CM/Overfitting, TreeSHAP & dự đoán 50.000 dòng test.csv
├── app/                                        # Web App đóng gói Champion Model (FastAPI + HTML/CSS/JS)
│   ├── main.py                                 # REST API chấm điểm đơn lẻ + SHAP live + chấm theo lô CSV
│   └── static/                                 # Giao diện kép: Cổng Ngân hàng Thực tế (/) & Cổng So sánh 15 Mô hình (/lab)
└── outputs/
    ├── Checklist_KHDLUD_Nhom1_2Nguoi.xlsx      # File Checklist tự động điền bảng 15 mô hình & sửa lỗi công thức mẫu
    ├── figures/                                # 14 biểu đồ chất lượng cao 300 dpi sẵn sàng chèn báo cáo Word/Slide
    ├── tables/                                 # Toàn bộ bảng CSV/Excel thống kê, benchmark 15 mô hình, phân tích lỗi, SHAP, luật IF-THEN
    ├── models/                                 # champion_bundle.joblib & model_metadata.json
    ├── test_predictions.csv                    # Dự đoán đầy đủ 50.000 hồ sơ archive/test.csv kèm luồng Xanh/Vàng/Đỏ
    └── sample_batch_50_dirty.csv               # 50 hồ sơ bẩn gốc dùng demo upload trực tiếp trên Web App
```

---

## 2. Hướng dẫn chạy toàn bộ hệ thống

Chạy tuần tự tại thư mục dự án:

```powershell
# 1. Thống kê mô tả, kiểm toán dữ liệu bẩn & vẽ biểu đồ EDA (Mục 3 & 4)
python src/eda_and_stats.py

# 2. Kiểm toán chuyển đổi nhãn & xuất 200 hồ sơ mẫu gán nhãn (Mục 2)
python src/labeling_audit.py
# Sau khi 2 thành viên điền Annotator_1_Label và Annotator_2_Label vào external_data/test_labeling_template_200.csv:
python src/labeling_audit.py --eval-manual

# 3. Huấn luyện & đối sánh 15 phiên bản mô hình + 5-Fold Group CV + xuất Checklist Excel (Mục 5 & 7-21)
python src/train_15_models.py

# 4. Phân tích lỗi chuyên sâu, TreeSHAP toàn cục/cục bộ & dự đoán 50.000 dòng test.csv (Mục 6 & 25)
python src/error_and_shap.py

# 5. Khởi chạy Web App Demo (Mục 22-25)
uvicorn app.main:app --host 127.0.0.1 --port 8500
```

Sau khi chạy lệnh (5) (hoặc bấm đúp `start_webapp.bat`), mở trình duyệt tại:
- **Cổng Ngân hàng Thực tế (dùng Champion `I 1.1`)**: **`http://127.0.0.1:8500/`**
- **Cổng Kỹ thuật & So sánh 15 Mô hình**: **`http://127.0.0.1:8500/lab`**
- **Tài liệu Swagger REST API**: **`http://127.0.0.1:8500/docs`**

---

## 3. Phân công công việc đề xuất cho Nhóm 02 người

| Hạng mục Checklist | Thành viên 1 (Data & Modeling Lead) | Thành viên 2 (Evaluation, XAI & App Lead) |
| :--- | :--- | :--- |
| **Phần 1: Xử lý dữ liệu (Mục 1–4)** | Tích hợp 3 nguồn (Kaggle + BLS + FRED), xây dựng Pipeline làm sạch theo `Customer_ID` & Feature Engineering; gán nhãn độc lập `Annotator_1` (200 mẫu). | Thống kê mô tả, kiểm toán dữ liệu bẩn & trực quan hóa EDA (6 biểu đồ); gán nhãn độc lập `Annotator_2` (200 mẫu) & tính Cohen's Kappa. |
| **Phần 2: Đánh giá mô hình (Mục 5–6)** | Thiết kế chiến lược chống Data Leakage (Group Split vs Time Split vs Random Split) & ma trận chi phí ngân hàng. | Thực hiện thống kê cặp lỗi, Slice Error Analysis và kiểm tra 30 ca sai nghiêm trọng (`Poor -> Good`). |
| **Phần 3: Cải tiến 15 mô hình (Mục 7–21)** | Chạy & phân tích các mô hình tuyến tính, xác suất, khoảng cách, cây & SVM (`A 1.0` – `E 1.1`) và Ensemble Boosting (`H 1.0` – `I 1.1`). | Chạy & phân tích Random Forest (`F 1.0`–`F 1.1`), Deep Learning MLP (`G 1.0`–`G 1.1`), tối ưu Cost-Aware Bayes & điền bảng 15 mô hình vào Checklist. |
| **Phần 4: Đóng gói & Video Demo (Mục 22–25)** | Trình bày phần dữ liệu, chống leakage & tiến trình cải tiến mô hình trong báo cáo & video (nửa đầu video). | Đóng gói Web App FastAPI + Live SHAP, chạy demo đơn lẻ & batch CSV, trình bày ứng dụng nghiệp vụ & SLA (nửa sau video). |

---

## 4. Kịch bản quay Video Demo Chương trình (7–8 phút — Mục 22)

1. **`0:00 – 1:15` — Giới thiệu đề tài & Bài toán kinh doanh**: Giới thiệu nhóm 2 người, Mã 1 (Credit Score), ý nghĩa ma trận chi phí ngân hàng (nhầm `Poor -> Good` gây nợ xấu) và 3 nguồn dữ liệu (Kaggle + BLS + FRED).
2. **`1:15 – 2:30` — Dữ liệu bẩn, Đánh nhãn & Chống Data Leakage**: Mở biểu đồ `02_dirty_data_audit.png`, `06_missing_before_after_restore.png`, `07_label_transition_audit.png` và **Tab 3** trên Web App để cho thấy Random Split bị rò rỉ dữ liệu (+10% ảo) so với Group Split chuẩn.
3. **`2:30 – 4:00` — Hành trình cải tiến 15 mô hình & Phân tích lỗi**: Trình bày bảng 15 mô hình trên **Tab 3** + biểu đồ `08_benchmark_15_models.png`, `11_overfitting_and_mlp_curves.png`, `13_shap_global_importance.png`.
4. **`4:00 – 6:30` — Demo trực tiếp Web App (`http://127.0.0.1:8500/` & `/lab`)**:
   - **Cổng Ngân hàng Thực tế (`/`)**: Nhập thông tin theo Wizard 3 bước hoặc nạp hồ sơ mẫu -> xem thẻ tín dụng ảo, đồng hồ điểm tín dụng (`300–850`), hạng AI, hạn mức đề xuất, biểu đồ giải thích **TreeSHAP**, và kéo thanh trượt **Bộ giả lập cải thiện điểm (Simulator)** để thấy điểm tín dụng thay đổi trực tiếp.
   - **Cổng So sánh 15 Mô hình (`/lab`)**: Chuyển sang `/lab` từ thanh điều hướng -> **Tab 1** đối chiếu trực tiếp mẫu Holdout ngẫu nhiên & bật chế độ **Cost-Aware Bayes**; **Tab 2** bấm **"Chạy thử ngay 50 hồ sơ bẩn mẫu (từ test.csv)"** để xem auto-cleaning & tải CSV; **Tab 3** trình bày bảng 15 mô hình kế thừa tăng dần.
5. **`6:30 – 7:45` — Ngữ cảnh nghiệp vụ, SLA & Kết luận**: Mở **Tab 4** trình bày địa chỉ áp dụng, đối tượng sử dụng, quy trình 3 luồng và bảng nghiệm thu SLA thực tế.
