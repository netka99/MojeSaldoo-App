from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("delivery", "0022_add_pw_document_type"),
    ]

    operations = [
        migrations.AddField(
            model_name="deliverydocument",
            name="crates_delivered",
            field=models.IntegerField(
                default=0,
                help_text="Liczba skrzynek wydanych klientowi przy tej dostawie (WZ).",
            ),
        ),
        migrations.AddField(
            model_name="deliverydocument",
            name="crates_returned",
            field=models.IntegerField(
                default=0,
                help_text="Liczba skrzynek odebranych od klienta przy tej dostawie (WZ).",
            ),
        ),
    ]
