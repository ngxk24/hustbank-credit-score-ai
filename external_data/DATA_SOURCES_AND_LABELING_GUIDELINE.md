# Nguồn Dữ Liệu Đa Nguồn & Quy Chuẩn Đánh Nhãn (Mục 1 & Mục 2 Checklist)

## 1. Tổng hợp 3 nguồn dữ liệu tích hợp (Mục 1 – Thu thập dữ liệu từ nhiều nguồn)

| STT | Nguồn dữ liệu | Tệp dữ liệu | Quy mô | Khóa ghép nối (Join Key) | Vai trò trong bài toán |
| :---: | :--- | :--- | :--- | :--- | :--- |
| 1 | **Kaggle – Credit Score Classification** (`parisrohan/credit-score-classification`) | `archive/train.csv`, `archive/test.csv` | 100.000 dòng train (T1–T8) + 50.000 dòng test (T9–T12), 12.500 khách hàng | `Customer_ID`, `Month`, `Occupation` | Dữ liệu cốt lõi gồm hồ sơ nhân khẩu học, thu nhập, cấu trúc nợ và hành vi thanh toán tín dụng. |
| 2 | **U.S. Bureau of Labor Statistics (BLS OEWS – May 2023)** (`https://www.bls.gov/oes/`) | `external_data/bls_occupation_benchmarks.csv` | 15 nhóm nghề nghiệp chuẩn mã SOC | `Occupation` | Cung cấp mức lương trung vị tham chiếu theo nghề (`BLS_Median_Annual_Wage_USD`) và điểm ổn định thu nhập (`Income_Stability_Score` 1–5) để tạo đặc trưng bối cảnh `Income_vs_BLS_Ratio`. |
| 3 | **Federal Reserve Economic Data (FRED – St. Louis Fed, 2022)** (`https://fred.stlouisfed.org/series/UNRATE`, `https://fred.stlouisfed.org/series/FEDFUNDS`) | `external_data/macro_monthly_fred_2022.csv` | 12 tháng (January–December 2022) | `Month` | Cung cấp tỷ lệ thất nghiệp Hoa Kỳ (`US_Unemployment_Rate_Pct`) và lãi suất điều hành Fed (`Fed_Funds_Rate_Pct`) theo tháng để tính chênh lệch lãi suất thực (`Interest_Spread_over_Fed`). |

---

## 2. Quy chuẩn Đánh nhãn Dữ liệu (Mục 2 – Đánh nhãn dữ liệu)

### 2.1. Mã hóa nhãn thứ tự cho biến mục tiêu
- `Poor` -> **`0`** (Rủi ro cao – Luồng Đỏ)
- `Standard` -> **`1`** (Rủi ro trung bình – Luồng Vàng)
- `Good` -> **`2`** (Tín dụng tốt – Luồng Xanh)

### 2.2. Bộ quy tắc gán nhãn nghiệp vụ tham chiếu chuẩn FICO (5 trụ cột)
Áp dụng cho **tập mẫu 200 hồ sơ chưa có nhãn** trích ngẫu nhiên từ `archive/test.csv` (`external_data/test_labeling_template_200.csv`) để 2 thành viên nhóm thực hiện gán nhãn kiểm chứng độc lập:

| Trụ cột đánh giá | Trọng số tham chiếu | Tín hiệu **Good (+2 điểm)** | Tín hiệu **Standard (+1 điểm)** | Tín hiệu **Poor (0 điểm)** |
| :--- | :---: | :--- | :--- | :--- |
| 1. Lịch sử thanh toán (`Delay_from_due_date`, `Num_of_Delayed_Payment`, `Payment_of_Min_Amount`) | 35% | Chậm trả `<= 10` ngày, số lần trễ `<= 8`, trả hơn mức tối thiểu (`No`) | Chậm trả `11–25` ngày hoặc trễ `9–16` lần | Chậm trả `> 25` ngày hoặc trễ `> 16` lần, chỉ trả mức tối thiểu (`Yes`) |
| 2. Dư nợ & Lãi suất (`Outstanding_Debt`, `Interest_Rate`) | 30% | Dư nợ `< 1.000 USD`, lãi suất `<= 12%` | Dư nợ `1.000–2.200 USD`, lãi suất `13–22%` | Dư nợ `> 2.200 USD`, lãi suất `> 22%` |
| 3. Cơ cấu tín dụng (`Credit_Mix`) | 15% | `Good` | `Standard` | `Bad` |
| 4. Độ dài lịch sử tín dụng (`Credit_History_Months`) | 10% | `>= 240` tháng (`>= 20` năm) | `120–239` tháng (`10–20` năm) | `< 120` tháng (`< 10` năm) |
| 5. Tín dụng mới & Số thẻ (`Num_Credit_Inquiries`, `Num_Credit_Card`) | 10% | `<= 4` lượt tra cứu, `<= 5` thẻ | `5–8` lượt tra cứu, `6–7` thẻ | `> 8` lượt tra cứu hoặc `> 7` thẻ |

**Quy tắc tổng hợp điểm (thang 0–100):**
- Tổng điểm `>= 68` -> **`Good`**
- Tổng điểm `42 – 67` -> **`Standard`**
- Tổng điểm `< 42` -> **`Poor`**

### 2.3. Quy trình kiểm toán nhãn & Đánh giá đồng thuận nhóm 2 người
1. **Kiểm toán nhiễu nhãn trên `train.csv`**: Chạy `python src/labeling_audit.py` để thống kê phân bố chuyển đổi nhãn trong 8 tháng của 12.500 khách hàng (phát hiện 5.208 KH ổn định, 7.262 KH chuyển 2 hạng, 30 KH nhảy qua cả 3 hạng) và đối chiếu **Cohen's Kappa** giữa nhãn quy tắc FICO với nhãn gốc `Credit_Score`.
2. **Đánh nhãn thủ công 200 hồ sơ từ `test.csv`**: Thành viên 1 và Thành viên 2 mở `external_data/test_labeling_template_200.csv`, tự điền độc lập 2 cột `Annotator_1_Label` và `Annotator_2_Label` (có sẵn cột `FICO_Rule_PreLabel` để tham khảo sau khi tự gán), sau đó chạy lại `python src/labeling_audit.py --eval-manual` để tự động tính **Inter-Annotator Agreement (Cohen's Kappa)** đưa vào báo cáo.
3. **Gán nhãn bán giám sát (Pseudo-Labeling)**: Thực nghiệm gán nhãn tự tin cao (`max_proba >= 0.90`) cho tập `test.csv` ở mô hình thử nghiệm nâng cao trong Phần 3.
